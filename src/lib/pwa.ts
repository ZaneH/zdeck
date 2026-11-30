export const SERVICE_WORKER_UPDATE_EVENT = "deck:update-ready";

const INSTALL_TIMEOUT_MS = 10_000;

let reloadRequested = false;

export type ServiceWorkerUpdateCheck =
  | { status: "ready" }
  | { status: "current" }
  | { status: "failed"; message: string }
  | { status: "unavailable"; message: string }
  | { status: "unsupported"; message: string };

export type ServiceWorkerUpdateApply =
  | { status: "applying" }
  | { status: "failed"; message: string };

function updatesSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    typeof window !== "undefined" &&
    ["http:", "https:"].includes(window.location.protocol)
  );
}

function waitForInstall(worker: ServiceWorker): Promise<"installed" | "redundant" | "timeout"> {
  if (worker.state === "installed") return Promise.resolve("installed");
  if (worker.state === "redundant") return Promise.resolve("redundant");
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = (result: "installed" | "redundant" | "timeout") => {
      worker.removeEventListener("statechange", onChange);
      clearTimeout(timer);
      resolve(result);
    };
    const onChange = () => {
      if (worker.state === "installed") finish("installed");
      else if (worker.state === "redundant") finish("redundant");
    };
    worker.addEventListener("statechange", onChange);
    timer = setTimeout(() => finish("timeout"), INSTALL_TIMEOUT_MS);
  });
}

/** True when a downloaded update is already waiting; works offline and wakes no network request. */
export async function hasWaitingServiceWorker(): Promise<boolean> {
  if (!updatesSupported()) return false;
  try {
    return Boolean((await navigator.serviceWorker.getRegistration())?.waiting);
  } catch {
    return false;
  }
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !updatesSupported()) return;

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadRequested) window.location.reload();
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((registration) => {
        const notify = () => {
          if (registration.waiting) {
            window.dispatchEvent(new Event(SERVICE_WORKER_UPDATE_EVENT));
          }
        };

        notify();
        registration.addEventListener("updatefound", () => {
          const worker = registration.installing;
          worker?.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              notify();
            }
          });
        });
      })
      .catch(() => {
        // Service workers are an enhancement; the app remains usable without one.
      });
  });
}

/** Deliberately asks the server for a newer worker. It never applies the update. */
export async function checkForServiceWorkerUpdate(): Promise<ServiceWorkerUpdateCheck> {
  if (!updatesSupported()) {
    return {
      status: "unsupported",
      message: "Updates are not supported here. Open the phone app through its HTTPS address.",
    };
  }

  let registration: ServiceWorkerRegistration | null | undefined;
  try {
    registration = await navigator.serviceWorker.getRegistration();
  } catch {
    return { status: "unavailable", message: "The update service is unavailable. Reload the page and try again." };
  }
  if (!registration) {
    return { status: "unavailable", message: "The update service is not running. Reload the page and try again." };
  }

  // A waiting worker is the answer even when the network is gone.
  if (registration.waiting) return { status: "ready" };

  try {
    await registration.update();
  } catch {
    return registration.waiting
      ? { status: "ready" }
      : { status: "failed", message: "Could not check for updates. Check the connection to the desktop and try again." };
  }

  if (registration.waiting) return { status: "ready" };
  const installing = registration.installing;
  if (installing) {
    const result = await waitForInstall(installing);
    if (result === "installed") return { status: "ready" };
    if (result === "timeout") {
      return { status: "failed", message: "The update did not finish installing. Try again." };
    }
    return { status: "failed", message: "The update failed to install. Try again." };
  }
  return { status: "current" };
}

export async function applyServiceWorkerUpdate(): Promise<ServiceWorkerUpdateApply> {
  if (!updatesSupported()) {
    return { status: "failed", message: "Updates are not supported here." };
  }
  let registration: ServiceWorkerRegistration | null | undefined;
  try {
    registration = await navigator.serviceWorker.getRegistration();
  } catch {
    return { status: "failed", message: "The update service is unavailable. Reload the page and try again." };
  }
  if (!registration?.waiting) {
    reloadRequested = false;
    return { status: "failed", message: "No update is ready to install. Check for updates first." };
  }
  reloadRequested = true;
  try {
    registration.waiting.postMessage({ type: "SKIP_WAITING" });
  } catch {
    reloadRequested = false;
    return { status: "failed", message: "The update could not be applied. Reload the page and try again." };
  }
  return { status: "applying" };
}

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyServiceWorkerUpdate,
  checkForServiceWorkerUpdate,
  hasWaitingServiceWorker,
  registerServiceWorker,
} from "../src/lib/pwa";

type Listener = () => void;

class FakeWorker {
  state: ServiceWorker["state"] = "installing";
  listeners = new Set<Listener>();
  messages: unknown[] = [];
  postMessageError: Error | null = null;

  addEventListener(_type: string, listener: Listener) {
    this.listeners.add(listener);
  }

  removeEventListener(_type: string, listener: Listener) {
    this.listeners.delete(listener);
  }

  postMessage(message: unknown) {
    if (this.postMessageError) throw this.postMessageError;
    this.messages.push(message);
  }

  setState(state: ServiceWorker["state"]) {
    this.state = state;
    for (const listener of [...this.listeners]) listener();
  }
}

class FakeRegistration {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  update = vi.fn(async () => {});
}

function stubServiceWorker(registration: FakeRegistration | null, protocol = "https:") {
  const getRegistration = vi.fn(async () => registration as unknown as ServiceWorkerRegistration | null);
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration, controller: null } });
  vi.stubGlobal("window", { location: { protocol } });
  return getRegistration;
}

async function flush() {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("manual service worker update check", () => {
  it("reports a waiting worker even when the network update fails", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker();
    registration.update.mockRejectedValue(new Error("offline"));
    stubServiceWorker(registration);

    expect(await checkForServiceWorkerUpdate()).toEqual({ status: "ready" });
    expect(registration.update).not.toHaveBeenCalled();
  });

  it("reports current only after a successful update with nothing installing", async () => {
    const registration = new FakeRegistration();
    stubServiceWorker(registration);

    expect(await checkForServiceWorkerUpdate()).toEqual({ status: "current" });
    expect(registration.update).toHaveBeenCalledOnce();
  });

  it("reports a failure, not current, when the update request rejects", async () => {
    const registration = new FakeRegistration();
    registration.update.mockRejectedValue(new Error("offline"));
    stubServiceWorker(registration);

    const result = await checkForServiceWorkerUpdate();
    expect(result.status).toBe("failed");
    expect(result).toHaveProperty("message");
  });

  it("waits for an installing worker to finish and cleans up its listener", async () => {
    const registration = new FakeRegistration();
    const worker = new FakeWorker();
    registration.update = vi.fn(async () => { registration.installing = worker; });
    stubServiceWorker(registration);

    const check = checkForServiceWorkerUpdate();
    await flush();
    expect(worker.listeners.size).toBe(1);
    worker.setState("installed");

    expect(await check).toEqual({ status: "ready" });
    expect(worker.listeners.size).toBe(0);
  });

  it("reports a failed install when the new worker becomes redundant", async () => {
    const registration = new FakeRegistration();
    const worker = new FakeWorker();
    registration.update = vi.fn(async () => { registration.installing = worker; });
    stubServiceWorker(registration);

    const check = checkForServiceWorkerUpdate();
    await flush();
    worker.setState("redundant");

    const result = await check;
    expect(result.status).toBe("failed");
    expect(worker.listeners.size).toBe(0);
  });

  it("bounds a stalled install with a timeout and removes listener and timer", async () => {
    vi.useFakeTimers();
    const registration = new FakeRegistration();
    const worker = new FakeWorker();
    registration.update = vi.fn(async () => { registration.installing = worker; });
    stubServiceWorker(registration);

    const check = checkForServiceWorkerUpdate();
    await flush();
    expect(worker.listeners.size).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);

    const result = await check;
    expect(result.status).toBe("failed");
    expect(result).toHaveProperty("message", "The update did not finish installing. Try again.");
    expect(worker.listeners.size).toBe(0);
  });

  it("reports unsupported without a service worker or secure context", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("window", { location: { protocol: "https:" } });
    expect((await checkForServiceWorkerUpdate()).status).toBe("unsupported");

    stubServiceWorker(new FakeRegistration(), "file:");
    expect((await checkForServiceWorkerUpdate()).status).toBe("unsupported");
  });

  it("reports unavailable when no registration exists", async () => {
    stubServiceWorker(null);
    expect((await checkForServiceWorkerUpdate()).status).toBe("unavailable");
    expect(await hasWaitingServiceWorker()).toBe(false);
  });

  it("detects a waiting worker without asking the network", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker();
    stubServiceWorker(registration);

    expect(await hasWaitingServiceWorker()).toBe(true);
    expect(registration.update).not.toHaveBeenCalled();
  });
});

describe("applying a downloaded update", () => {
  it("reloads on explicit apply even if the page started without a controller", async () => {
    vi.stubEnv("PROD", true);
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker();
    const getRegistration = stubServiceWorker(registration);
    const reload = vi.fn();
    const listeners = new Map<string, () => void>();
    vi.stubGlobal("navigator", { serviceWorker: {
      getRegistration, controller: null,
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    } });
    vi.stubGlobal("window", {
      location: { protocol: "https:", reload }, addEventListener: vi.fn(),
    });
    // Reset any apply intent retained from another test.
    registration.waiting = null;
    await applyServiceWorkerUpdate();
    registerServiceWorker();
    listeners.get("controllerchange")?.();
    expect(reload).not.toHaveBeenCalled();
    registration.waiting = new FakeWorker();
    await applyServiceWorkerUpdate();
    listeners.get("controllerchange")?.();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("returns an actionable failure when no worker is waiting", async () => {
    stubServiceWorker(new FakeRegistration());
    const result = await applyServiceWorkerUpdate();
    expect(result.status).toBe("failed");
    expect(result).toHaveProperty("message", "No update is ready to install. Check for updates first.");
  });

  it("returns a failure when posting to the waiting worker throws", async () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker();
    registration.waiting.postMessageError = new Error("worker gone");
    stubServiceWorker(registration);

    const result = await applyServiceWorkerUpdate();
    expect(result.status).toBe("failed");
    expect(result).toHaveProperty("message");
  });

  it("asks a waiting worker to activate without reloading immediately", async () => {
    const registration = new FakeRegistration();
    const worker = new FakeWorker();
    registration.waiting = worker;
    stubServiceWorker(registration);

    expect(await applyServiceWorkerUpdate()).toEqual({ status: "applying" });
    expect(worker.messages).toEqual([{ type: "SKIP_WAITING" }]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ read: vi.fn(), set: vi.fn(), effect: null as null | (() => void | (() => void)) }));
vi.mock("react", () => ({
  useState: () => [{ ids: [], failed: false }, mocks.set],
  useEffect: (effect: () => void | (() => void)) => { mocks.effect = effect; },
}));
vi.mock("../src/lib/nativeActions", () => ({ runningWorkflows: mocks.read }));
import { useWorkflowActivity } from "../src/lib/useWorkflowActivity";

let cleanup: (() => void) | void;
let windowTarget: EventTarget;
let documentTarget: EventTarget & { hidden: boolean };
const flush = () => new Promise<void>(resolve => queueMicrotask(resolve));
function mount(native = true) {
  useWorkflowActivity(native);
  cleanup = mocks.effect!();
}
beforeEach(() => {
  vi.useFakeTimers();
  mocks.read.mockReset().mockResolvedValue(["stream"]);
  mocks.set.mockClear();
  windowTarget = new EventTarget();
  documentTarget = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("window", Object.assign(windowTarget, { setInterval, clearInterval }));
  vi.stubGlobal("document", documentTarget);
});
afterEach(() => { cleanup?.(); cleanup = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("native workflow activity observation", () => {
  it("refreshes running and idle state and fails closed until recovery", async () => {
    mount(); await flush();
    expect(mocks.set).toHaveBeenLastCalledWith({ ids: ["stream"], failed: false });
    mocks.read.mockResolvedValue([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.set).toHaveBeenLastCalledWith({ ids: [], failed: false });
    mocks.read.mockRejectedValue(new Error("offline"));
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.set).toHaveBeenLastCalledWith({ ids: [], failed: true });
    mocks.read.mockResolvedValue(["other"]);
    windowTarget.dispatchEvent(new Event("focus")); await flush();
    expect(mocks.set).toHaveBeenLastCalledWith({ ids: ["other"], failed: false });
  });
  it("avoids overlapping reads and ignores replies after unmount", async () => {
    let resolve!: (ids: string[]) => void;
    mocks.read.mockReturnValue(new Promise<string[]>(done => { resolve = done; }));
    mount();
    await vi.advanceTimersByTimeAsync(1000);
    windowTarget.dispatchEvent(new Event("focus"));
    expect(mocks.read).toHaveBeenCalledTimes(1);
    cleanup?.(); cleanup = undefined;
    resolve(["stream"]); await flush();
    await vi.advanceTimersByTimeAsync(1000);
    windowTarget.dispatchEvent(new Event("focus"));
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.set).not.toHaveBeenCalled();
  });
  it("does not read in the browser or while hidden; refreshes on visibility", async () => {
    mount(false); await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.read).not.toHaveBeenCalled();
    documentTarget.hidden = true;
    mount(); await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.read).not.toHaveBeenCalled();
    documentTarget.hidden = false;
    documentTarget.dispatchEvent(new Event("visibilitychange")); await flush();
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });
});

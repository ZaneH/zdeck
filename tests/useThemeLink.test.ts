import { beforeEach, describe, expect, it, vi } from "vitest";
import fixture from "./fixtures/theme-packages/midnight-maze.json";
import { validateThemePackage } from "../src/lib/themePackage";
import { EMPTY_THEME_LINK } from "../src/lib/nativeThemeLink";
import type { ThemeLinkView } from "../src/lib/nativeThemeLink";
import { createThemeLinkSession } from "../src/lib/useThemeLink";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  native: vi.fn(() => true),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("../src/lib/native", () => ({ nativeAvailable: mocks.native }));

const pkg = validateThemePackage(fixture)!;
const source = JSON.stringify(pkg);
const reviewA = { reviewId: "c".repeat(32), id: pkg.id, version: pkg.version, sha256: "a".repeat(64) };
const reviewB = { reviewId: "d".repeat(32), id: pkg.id, version: pkg.version, sha256: "b".repeat(64) };
const viewA: ThemeLinkView = { busy: false, review: reviewA, source, error: null };
const viewB: ThemeLinkView = { busy: false, review: reviewB, source, error: null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function harness() {
  let view = EMPTY_THEME_LINK;
  const apply = vi.fn((update: (current: ThemeLinkView) => ThemeLinkView) => { view = update(view); });
  return { session: createThemeLinkSession(apply), apply, current: () => view };
}

async function started() {
  let listener!: () => void;
  mocks.listen.mockImplementation(async (_event, onChange: () => void) => { listener = onChange; return vi.fn(); });
  mocks.invoke.mockResolvedValueOnce(viewA);
  const local = harness();
  local.session.start();
  await vi.waitFor(() => expect(local.current()).toEqual(viewA));
  local.apply.mockClear();
  return { ...local, fire: () => listener() };
}

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.listen.mockReset();
  mocks.native.mockReturnValue(true);
});

describe("useThemeLink session", () => {
  it("keeps a newer listener review when a stale dismiss fails", async () => {
    const local = await started();
    const dismissal = deferred<unknown>();
    mocks.invoke.mockImplementation((command: string) =>
      command === "theme_link_dismiss" ? dismissal.promise : Promise.resolve(viewB));

    const pending = local.session.dismiss(reviewA.reviewId);
    local.fire();
    await vi.waitFor(() => expect(local.current()).toEqual(viewB));

    dismissal.reject(new Error("stale dismiss failure"));
    await pending;
    expect(local.current()).toEqual(viewB);
  });

  it("keeps a newer listener review when a stale retry fails", async () => {
    const local = await started();
    const retry = deferred<unknown>();
    mocks.invoke.mockImplementation((command: string) =>
      command === "theme_link_retry" ? retry.promise : Promise.resolve(viewB));

    const pending = local.session.retry(reviewA.reviewId);
    local.fire();
    await vi.waitFor(() => expect(local.current()).toEqual(viewB));

    retry.reject(new Error("stale retry failure"));
    await pending;
    expect(local.current()).toEqual(viewB);
  });

  it("refreshes after a successful dismissal", async () => {
    const local = await started();
    mocks.invoke.mockImplementation((command: string) =>
      Promise.resolve(command === "theme_link_dismiss" ? null : EMPTY_THEME_LINK));

    await local.session.dismiss(reviewA.reviewId);
    expect(local.current()).toEqual(EMPTY_THEME_LINK);
  });

  it("never applies a result after cleanup", async () => {
    let listener!: () => void;
    const stop = vi.fn();
    mocks.listen.mockImplementation(async (_event, onChange: () => void) => { listener = onChange; return stop; });
    const pending = deferred<ThemeLinkView>();
    mocks.invoke.mockReturnValue(pending.promise);
    const local = harness();
    local.session.start();
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("theme_link_view"));

    local.session.dispose();
    pending.resolve(viewA);
    await Promise.resolve();
    await Promise.resolve();
    listener();
    await Promise.resolve();
    expect(local.apply).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalled();
  });
});

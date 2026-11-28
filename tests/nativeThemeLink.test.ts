import { beforeEach, describe, expect, it, vi } from "vitest";
import fixture from "./fixtures/theme-packages/midnight-maze.json";
import { validateThemePackage } from "../src/lib/themePackage";
import {
  EMPTY_THEME_LINK,
  parseThemeLinkView,
  themeLinkDismiss,
  themeLinkError,
  themeLinkListen,
  themeLinkRetry,
  themeLinkView,
} from "../src/lib/nativeThemeLink";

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
const review = {
  reviewId: "c".repeat(32),
  id: pkg.id,
  version: pkg.version,
  sha256: "a".repeat(64),
};
const ready = { busy: false, review, source, error: null };
const busy = { busy: true, review, source: null, error: null };

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.listen.mockReset();
  mocks.native.mockReturnValue(true);
});

describe("native theme install links", () => {
  it("strictly parses busy, ready and notice replies and rejects identity or source mismatches", () => {
    expect(parseThemeLinkView(EMPTY_THEME_LINK)).toEqual(EMPTY_THEME_LINK);
    expect(parseThemeLinkView(busy)).toEqual(busy);
    expect(parseThemeLinkView(ready)).toEqual(ready);
    const notice = { busy: false, review: null, source: null, error: "This theme install link is invalid." };
    expect(parseThemeLinkView(notice)).toEqual(notice);
    for (const bad of [
      null,
      { ...ready, extra: true },
      { ...ready, busy: "no" },
      { ...ready, review: { ...review, reviewId: "C".repeat(32) } },
      { ...ready, review: { ...review, id: "Fixture" } },
      { ...ready, review: { ...review, version: "latest" } },
      { ...ready, review: { ...review, sha256: "A".repeat(64) } },
      { ...ready, review: { ...review, extra: true } },
      { ...ready, source: "{}" },
      { ...ready, source: JSON.stringify({ ...pkg, version: "9.9.9" }) },
      { ...ready, source: JSON.stringify({ ...pkg, id: "other" }) },
      { ...ready, source: " ".repeat(16 * 1024 + 1) },
      { ...ready, error: "failure" },
      { ...busy, source },
      { ...busy, error: "failure" },
      { ...EMPTY_THEME_LINK, source },
      { ...EMPTY_THEME_LINK, review },
      { ...EMPTY_THEME_LINK, error: "bad\nmessage" },
      { ...EMPTY_THEME_LINK, error: 42 },
    ]) {
      expect(parseThemeLinkView(bad)).toBeNull();
    }
  });

  it("fetches only a strictly parsed view and passes no caller-controlled URL", async () => {
    mocks.invoke.mockResolvedValue(ready);
    expect(await themeLinkView()).toEqual(ready);
    expect(mocks.invoke).toHaveBeenCalledWith("theme_link_view");

    mocks.invoke.mockResolvedValue({ ...ready, extra: true });
    await expect(themeLinkView()).rejects.toThrow("unavailable");
  });

  it("dismisses and retries only opaque review tokens", async () => {
    mocks.invoke.mockResolvedValue(null);
    await themeLinkDismiss(review.reviewId);
    expect(mocks.invoke).toHaveBeenLastCalledWith("theme_link_dismiss", { reviewId: review.reviewId });
    await themeLinkDismiss(null);
    expect(mocks.invoke).toHaveBeenLastCalledWith("theme_link_dismiss", { reviewId: null });
    await themeLinkRetry(review.reviewId);
    expect(mocks.invoke).toHaveBeenLastCalledWith("theme_link_retry", { reviewId: review.reviewId });

    mocks.invoke.mockClear();
    await expect(themeLinkDismiss("scan")).rejects.toThrow("no longer current");
    await expect(themeLinkRetry("scan")).rejects.toThrow("no longer current");
    expect(mocks.invoke).not.toHaveBeenCalled();

    mocks.invoke.mockResolvedValue("ok");
    await expect(themeLinkDismiss(null)).rejects.toThrow("could not be dismissed");
    await expect(themeLinkRetry(review.reviewId)).rejects.toThrow("could not be retried");
  });

  it("listens to the native change event and sanitizes failures", async () => {
    const stop = vi.fn();
    mocks.listen.mockResolvedValue(stop);
    const onChange = vi.fn();
    expect(await themeLinkListen(onChange)).toBe(stop);
    expect(mocks.listen).toHaveBeenCalledWith("theme-link-changed", onChange);
    expect(themeLinkError("No theme link is current.")).toBe("No theme link is current.");
    expect(themeLinkError("bad\u0000message")).toBe("bad message");
    expect(themeLinkError({ message: "x".repeat(700) })).toHaveLength(600);
    expect(themeLinkError({ hidden: true })).toBe("The theme link could not be reviewed. Open the link again.");
  });

  it("refuses every operation outside the desktop app", async () => {
    mocks.native.mockReturnValue(false);
    await expect(themeLinkView()).rejects.toThrow("desktop app");
    await expect(themeLinkDismiss(null)).rejects.toThrow("desktop app");
    await expect(themeLinkRetry(review.reviewId)).rejects.toThrow("desktop app");
    expect(await themeLinkListen(() => {})).toEqual(expect.any(Function));
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

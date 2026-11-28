import { describe, expect, it, vi } from "vitest";
import { forwardThemeSurfaceKey, registerThemeSurfaceKeyHandler } from "../src/lib/themeSurfaceEvents";

function keyEvent({ prevented = false, menu = false } = {}) {
  const querySelector = vi.fn(() => (menu ? {} : null));
  const target = { nodeType: 1, ownerDocument: { querySelector } };
  const event = {
    defaultPrevented: prevented,
    target,
    preventDefault: vi.fn(),
  };
  return { event: event as unknown as KeyboardEvent, target, querySelector, prevented: event.preventDefault };
}

describe("isolated surface key bridge", () => {
  it("forwards the original frame event to every registered handler", () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = registerThemeSurfaceKeyHandler(first);
    const offSecond = registerThemeSurfaceKeyHandler(second);
    const { event, target, querySelector } = keyEvent();

    forwardThemeSurfaceKey(event);

    expect(first).toHaveBeenCalledWith(event);
    expect(second).toHaveBeenCalledWith(event);
    expect(first.mock.calls[0][0].target).toBe(target);
    expect(querySelector).toHaveBeenCalledWith("dialog[open], [role='menu']");
    // A parent handler can still cancel the real key event.
    (first.mock.calls[0][0] as KeyboardEvent).preventDefault?.();
    expect(event.preventDefault).toHaveBeenCalledOnce();
    offFirst();
    offSecond();
  });

  it("does not forward a key a child control already claimed", () => {
    const handler = vi.fn();
    registerThemeSurfaceKeyHandler(handler);
    forwardThemeSurfaceKey(keyEvent({ prevented: true }).event);
    expect(handler).not.toHaveBeenCalled();
  });

  it("does not forward while the frame has an open menu or dialog", () => {
    const handler = vi.fn();
    registerThemeSurfaceKeyHandler(handler);
    forwardThemeSurfaceKey(keyEvent({ menu: true }).event);
    expect(handler).not.toHaveBeenCalled();
  });

  it("stops delivering after teardown and tolerates handlers unregistering mid-dispatch", () => {
    const late = vi.fn();
    const once = vi.fn(() => off());
    const off = registerThemeSurfaceKeyHandler(once);
    const offLate = registerThemeSurfaceKeyHandler(late);
    forwardThemeSurfaceKey(keyEvent().event);
    expect(once).toHaveBeenCalledOnce();
    expect(late).toHaveBeenCalledOnce();
    forwardThemeSurfaceKey(keyEvent().event);
    expect(once).toHaveBeenCalledOnce();
    expect(late).toHaveBeenCalledTimes(2);
    offLate();
    forwardThemeSurfaceKey(keyEvent().event);
    expect(late).toHaveBeenCalledTimes(2);
  });
});

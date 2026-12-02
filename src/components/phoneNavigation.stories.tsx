import { useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import appCss from "../styles.css?inline";
import { IsolatedThemeSurface } from "./IsolatedThemeSurface";
import { PhoneNavigationIndicators, PhoneSectionNav, usePhoneNavigation } from "./phoneNavigation";

function NavigationFixture({ tall = false, tallFirst = false, landscape = false, extraPage = false, frameFirst = false, declinePageChange = false }: { tall?: boolean; tallFirst?: boolean; landscape?: boolean; extraPage?: boolean; frameFirst?: boolean; declinePageChange?: boolean }) {
  const scrollerRef = useRef<HTMLElement>(null);
  const [pageId, setPageId] = useState("a");
  const [clicks, setClicks] = useState(0);
  const pages = [{ id: "a", name: "First" }, { id: "b", name: "Second" }, ...(extraPage ? [{ id: "c", name: "Third" }] : [])];
  const navigation = usePhoneNavigation({
    pageId, pageIds: pages.map((page) => page.id), sectionIds: ["one", "two", "three"],
    onPageChange: declinePageChange ? () => {} : setPageId, scrollerRef,
  });
  return <div data-page={pageId} data-section-index={navigation.sectionIndex} data-clicks={clicks} style={{ position: "relative" }}>
    <main ref={scrollerRef} {...navigation.pagerProps} aria-label="Swipe sections" style={{
      width: landscape ? 640 : 360, height: landscape ? 220 : 400, boxSizing: "border-box", overflowY: "auto",
      display: "flex", flexDirection: "column", touchAction: "pan-y", overscrollBehavior: "contain",
      // Like both phone callers, section appearance changes the scroller's layout.
      padding: navigation.sectionIndex === 1 ? 28 : 16,
      gap: navigation.sectionIndex === 1 ? 22 : 18,
      background: navigation.sectionIndex === 1 ? "#eee" : "#234",
    }}>
      <div className="phone-page-heading"><h1>{pages.find((page) => page.id === pageId)?.name}</h1></div>
      {["one", "two", "three"].map((id, index) => {
        const controls = <>
          <button type="button" onClick={() => setClicks((current) => current + 1)}>Action {id}</button>
          <button type="button" role="switch" aria-checked="false" onClick={() => setClicks((current) => current + 1)}>Toggle {id}</button>
          <input type="range" aria-label={`Volume ${id}`} />
          <div role="slider" aria-label={`Custom slider ${id}`} aria-valuenow={50} tabIndex={0}>Slider</div>
          <div className="dial-face" aria-label={`Dial ${id}`}>Dial</div>
          <div className="control-tile">Tile {id}</div>
          <input aria-label={`Text ${id}`} />
          <div role="menu" aria-label={`Menu ${id}`}>Menu</div>
        </>;
        return <section key={id} data-phone-section={id}
          style={{ height: (tall && index === 1) || (tallFirst && index === 0) ? 1000 : 320, minHeight: "100%", flexShrink: 0 }}>
          <h2 className="section-heading">{id}</h2>
          {frameFirst && index === 0
            ? <IsolatedThemeSurface title="Framed section controls" stylesheets={[appCss]}>{controls}</IsolatedThemeSurface>
            : controls}
        </section>;
      })}
      <div aria-hidden="true" style={{ height: 400, flexShrink: 0 }} />
    </main>
    <PhoneNavigationIndicators pages={pages}
      pageId={pageId} onPageSelect={setPageId}
      sections={["one", "two", "three"].map((id) => ({ id, name: id }))}
      sectionIndex={navigation.sectionIndex} onSectionSelect={navigation.goToSection} scrollerRef={scrollerRef} />
    <PhoneSectionNav count={3} index={navigation.sectionIndex} onSelect={navigation.goToSection}
      announcement={navigation.announcement} />
  </div>;
}

function MemoryFixture() {
  const scrollerRef = useRef<HTMLElement>(null);
  const [pageId, setPageId] = useState("a");
  const [pageSections, setPageSections] = useState<Record<string, string[]>>({
    a: ["one", "two", "three"], b: ["one", "two", "three"], c: [],
  });
  const pages = [{ id: "a", name: "First" }, { id: "b", name: "Second" }, { id: "c", name: "Empty" }];
  const sectionIds = pageSections[pageId] ?? [];
  const navigation = usePhoneNavigation({
    pageId, pageIds: pages.map((page) => page.id), sectionIds,
    onPageChange: setPageId, scrollerRef,
  });
  return <div data-page={pageId} data-section-index={navigation.sectionIndex} style={{ position: "relative" }}>
    <main ref={scrollerRef} {...navigation.pagerProps} aria-label="Per-page section memory" style={{
      width: 360, height: 400, boxSizing: "border-box", overflowY: "auto",
      display: "flex", flexDirection: "column", touchAction: "pan-y", overscrollBehavior: "contain",
      // Layout depends on the active section, like the real phone surfaces.
      padding: 16 + navigation.sectionIndex * 6, gap: 18, background: "#234",
    }}>
      <div className="phone-page-heading"><h1>{pages.find((page) => page.id === pageId)?.name}</h1></div>
      {sectionIds.map((id) => <section key={id} data-phone-section={id}
        style={{ height: 320, minHeight: "100%", flexShrink: 0 }}>
        <h2 className="section-heading">{id}</h2>
      </section>)}
      <div aria-hidden="true" style={{ height: 400, flexShrink: 0 }} />
    </main>
    <div style={{ display: "flex", gap: 4 }}>
      <button type="button" onClick={() => setPageSections((current) => ({ ...current, a: ["one", "three", "two"] }))}>Move A two last</button>
      <button type="button" onClick={() => setPageSections((current) => ({ ...current, a: current.a.filter((id) => id !== "two") }))}>Remove A two</button>
    </div>
    <PhoneNavigationIndicators pages={pages}
      pageId={pageId} onPageSelect={setPageId}
      sections={sectionIds.map((id) => ({ id, name: id }))}
      sectionIndex={navigation.sectionIndex} onSectionSelect={navigation.goToSection} scrollerRef={scrollerRef} />
    <PhoneSectionNav count={sectionIds.length} index={navigation.sectionIndex} onSelect={navigation.goToSection}
      announcement={navigation.announcement} />
  </div>;
}

const meta = {
  title: "Phone/Navigation",
  component: NavigationFixture,
  parameters: { layout: "centered" },
} satisfies Meta<typeof NavigationFixture>;
export default meta;
type Story = StoryObj<typeof meta>;

function touch(target: Element, type: string, x: number, y: number, count = type === "touchend" || type === "touchcancel" ? 0 : 1) {
  const point = new Touch({ identifier: 1, target, clientX: x, clientY: y });
  const event = new TouchEvent(type, {
    bubbles: true, cancelable: true,
    touches: Array.from({ length: count }, (_, identifier) => new Touch({ identifier, target, clientX: x, clientY: y })),
    changedTouches: [point],
  });
  target.dispatchEvent(event);
  return event;
}

function pointer(target: Element, type: string, x: number, y: number, pointerId = 1, pointerType = "mouse") {
  target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerId, pointerType, isPrimary: true, clientX: x, clientY: y,
  }));
}

const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function swipe(target: Element, dy: number) {
  touch(target, "touchstart", 100, 200);
  const prevented = touch(target, "touchmove", 100, 200 + dy).defaultPrevented;
  touch(target, "touchend", 100, 200 + dy);
  return prevented;
}

function stubReducedMotion(matches: boolean) {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => query.includes("prefers-reduced-motion")
    ? ({ matches } as MediaQueryList)
    : original.call(window, query)) as typeof window.matchMedia;
  return () => { window.matchMedia = original; };
}

function click(target: Element) {
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
}

function elements(canvas: HTMLElement) {
  const main = canvas.querySelector<HTMLElement>("main")!;
  const shell = main.parentElement!;
  const sections = Array.from(main.querySelectorAll<HTMLElement>("[data-phone-section]"));
  const atSection = async (index: number) => {
    await waitFor(() => {
      expect(shell.dataset.sectionIndex).toBe(String(index));
      const top = main.getBoundingClientRect().top + parseFloat(getComputedStyle(main).paddingTop);
      if (index === 0) expect(main.scrollTop).toBe(0);
      else expect(Math.abs(sections[index].getBoundingClientRect().top - top)).toBeLessThanOrEqual(1);
    });
    await frame();
    await frame();
    expect(shell.dataset.sectionIndex).toBe(String(index));
  };
  return { main, shell, sections, atSection };
}

// Stable surface for browser-generated touch sequences, without a scripted play gesture.
export const TouchSurface: Story = { args: { frameFirst: true, tall: true } };

export const SequentialSwipes: Story = {
  play: async ({ canvasElement }) => {
    const { main, shell, atSection } = elements(canvasElement);
    const changes: string[] = [];
    const observer = new MutationObserver((records) => {
      changes.push(...records.map((record) => record.oldValue!));
    });
    observer.observe(shell, { attributes: true, attributeFilter: ["data-section-index"], attributeOldValue: true });
    try {
      for (const index of [1, 2, 1, 0, 1, 0]) {
        const before = shell.dataset.sectionIndex!;
        const dy = index > Number(before) ? -120 : 120;
        pointer(main, "pointerdown", 100, 200, 1, "touch");
        touch(main, "touchstart", 100, 200);
        expect(touch(main, "touchmove", 100, 200 + dy).defaultPrevented).toBe(true);
        // A browser can cancel the pointer stream without cancelling the touch stream.
        pointer(main, "pointercancel", 100, 200 + dy, 1, "touch");
        await frame();
        expect(shell.dataset.sectionIndex).toBe(before);
        touch(main, "touchend", 100, 200 + dy);
        await atSection(index);
        changes.push(`settled:${index}`);
      }
      expect(changes).toEqual([
        "0", "settled:1", "1", "settled:2", "2", "settled:1",
        "1", "settled:0", "0", "settled:1", "1", "settled:0",
      ]);
      expect(shell.dataset.page).toBe("a");
    } finally {
      observer.disconnect();
    }
  },
};

export const FirstSectionRestoresPageTitle: Story = {
  play: async ({ canvasElement }) => {
    const { main, sections, atSection } = elements(canvasElement);
    const title = main.querySelector<HTMLElement>(".phone-page-heading")!;
    const atTop = async () => {
      await atSection(0);
      expect(title.getBoundingClientRect().top).toBeGreaterThanOrEqual(main.getBoundingClientRect().top);
      expect(sections[1].querySelector(".section-heading")!.getBoundingClientRect().top).toBeGreaterThanOrEqual(main.getBoundingClientRect().bottom);
    };
    await atTop();
    for (let repeat = 0; repeat < 3; repeat += 1) {
      for (const [dy, index] of [[-120, 1], [120, 0]]) {
        touch(main, "touchstart", 100, 200);
        touch(main, "touchmove", 100, 200 + dy);
        touch(main, "touchend", 100, 200 + dy);
        await atSection(index);
      }
      await atTop();
    }
  },
};

export const TallFirstSectionRestoresPageTitle: Story = {
  args: { tallFirst: true },
  play: async ({ canvasElement }) => {
    const { main, atSection } = elements(canvasElement);
    // A short scroll can hide the title while the section itself is still at its start.
    touch(main, "touchstart", 100, 200);
    touch(main, "touchmove", 100, 180);
    touch(main, "touchend", 100, 180);
    expect(main.scrollTop).toBe(20);
    touch(main, "touchstart", 100, 200);
    touch(main, "touchmove", 100, 320);
    touch(main, "touchend", 100, 320);
    await atSection(0);
    // Scrolling back through a tall first section must also include the page heading.
    touch(main, "touchstart", 100, 200);
    touch(main, "touchmove", 100, -200);
    touch(main, "touchend", 100, -200);
    expect(main.scrollTop).toBe(400);
    touch(main, "touchstart", 100, 200);
    touch(main, "touchmove", 100, 1000);
    touch(main, "touchend", 100, 1000);
    await atSection(0);
  },
};

export const CancelledAndControlGestures: Story = {
  play: async ({ canvasElement }) => {
    const { main, shell, atSection } = elements(canvasElement);
    pointer(main, "pointerdown", 200, 200);
    pointer(main, "pointercancel", 100, 200);
    pointer(main, "pointerup", 60, 200);
    expect(shell.dataset.page).toBe("a");
    pointer(main, "pointerdown", 200, 200, 1);
    pointer(main, "pointerup", 60, 200, 2);
    expect(shell.dataset.page).toBe("a");

    touch(main, "touchstart", 100, 200);
    touch(main, "touchmove", 100, 80);
    touch(main, "touchcancel", 100, 80);
    touch(main, "touchend", 100, 80);
    await atSection(0);
    touch(main, "touchstart", 100, 200);
    touch(main, "touchmove", 100, 80, 2);
    touch(main, "touchend", 100, 80);
    await atSection(0);

    for (const target of main.querySelectorAll("input, [role=slider], .dial-face, [role=menu]")) {
      pointer(target, "pointerdown", 200, 200);
      touch(target, "touchstart", 100, 200);
      // Drag owners keep native touch behavior; paging must not intercept their gesture.
      expect(touch(target, "touchmove", 100, 80).defaultPrevented).toBe(false);
      touch(target, "touchend", 100, 80);
      pointer(target, "pointerup", 60, 200);
      await atSection(0);
      expect(shell.dataset.page).toBe("a");
    }
    touch(main, "touchstart", 100, 200);
    // Small drift still belongs to the control, so its tap can complete.
    expect(touch(main, "touchmove", 100, 194).defaultPrevented).toBe(false);
    expect(touch(main, "touchmove", 100, 180).defaultPrevented).toBe(true);
    touch(main, "touchend", 100, 180);
    await atSection(0);

    // Cancelled sequences do not poison subsequent vertical or horizontal gestures.
    touch(main, "touchstart", 100, 200);
    touch(main, "touchmove", 100, 80);
    touch(main, "touchend", 100, 80);
    await atSection(1);
    pointer(main, "pointerdown", 200, 200);
    pointer(main, "pointerup", 60, 200);
    await waitFor(() => expect(shell.dataset.page).toBe("b"));
    await waitFor(() => expect(main.scrollTop).toBe(0));
    expect(shell.dataset.sectionIndex).toBe("0");
  },
};

export const SwipeOverOrdinaryControls: Story = {
  play: async ({ canvasElement }) => {
    const { shell, sections, atSection } = elements(canvasElement);
    const first = sections[0];
    const targets = [
      first.querySelector("button")!,
      first.querySelector("[role=switch]")!,
      first.querySelector(".control-tile")!,
    ];
    for (const target of targets) {
      expect(swipe(target, -120)).toBe(true);
      await atSection(1);
      click(target);
      expect(shell.dataset.clicks).toBe("0");
      expect(shell.dataset.page).toBe("a");
      canvasElement.querySelector<HTMLButtonElement>('[aria-label="Previous section"]')!.click();
      await atSection(0);
    }
    expect(shell.dataset.sectionIndex).toBe("0");
  },
};

export const TapSurvivesSmallDrift: Story = {
  play: async ({ canvasElement }) => {
    const { main, shell, sections, atSection } = elements(canvasElement);
    const button = sections[0].querySelector<HTMLButtonElement>("button")!;
    pointer(button, "pointerdown", 100, 200);
    touch(button, "touchstart", 100, 200);
    expect(touch(button, "touchmove", 100, 206).defaultPrevented).toBe(false);
    touch(button, "touchend", 100, 206);
    pointer(button, "pointerup", 100, 206);
    click(button);
    await waitFor(() => expect(shell.dataset.clicks).toBe("1"));
    await atSection(0);
    expect(main.scrollTop).toBe(0);
  },
};

export const FramedSurfaceSwipe: Story = {
  render: () => <NavigationFixture frameFirst />,
  play: async ({ canvasElement }) => {
    const { shell, atSection } = elements(canvasElement);
    const iframe = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Framed section controls"]')!;
    const frameButton = async () => {
      await waitFor(() => expect(iframe.contentDocument?.querySelector("button")).toBeTruthy());
      return iframe.contentDocument!.querySelector<HTMLButtonElement>("button")!;
    };
    const button = await frameButton();
    // The frame owns its touchmove, so it must forward the original cancelable event.
    expect(swipe(button, -120)).toBe(true);
    await atSection(1);
    expect(shell.dataset.clicks).toBe("0");
    expect(shell.dataset.page).toBe("a");

    click(button);
    await frame();
    expect(shell.dataset.clicks).toBe("0");
    canvasElement.querySelector<HTMLButtonElement>('[aria-label="Previous section"]')!.click();
    await atSection(0);

    // The frame's own slider keeps its drag and does not page.
    const slider = iframe.contentDocument!.querySelector("input[type=range]")!;
    expect(swipe(slider, -120)).toBe(false);
    await atSection(0);
    expect(shell.dataset.page).toBe("a");
  },
};

export const SliderAndDialKeepOwnDrag: Story = {
  play: async ({ canvasElement }) => {
    const { shell, sections, atSection } = elements(canvasElement);
    for (const target of sections[0].querySelectorAll("input, [role=slider], .dial-face, [role=menu]")) {
      expect(swipe(target, -120)).toBe(false);
      touch(target, "touchstart", 240, 200);
      expect(touch(target, "touchmove", 100, 200).defaultPrevented).toBe(false);
      touch(target, "touchend", 100, 200);
      await atSection(0);
      expect(shell.dataset.page).toBe("a");
    }
  },
};

export const DeclinedPageChangeRecovers: Story = {
  args: { declinePageChange: true },
  play: async ({ canvasElement }) => {
    const { main, shell, sections, atSection } = elements(canvasElement);
    const button = sections[0].querySelector("button")!;
    touch(button, "touchstart", 240, 200);
    touch(button, "touchmove", 120, 200);
    touch(button, "touchend", 120, 200);
    await waitFor(() => expect(main.hasAttribute("data-phone-page-drag")).toBe(false));
    expect(shell.dataset.page).toBe("a");
    expect(main.style.getPropertyValue("--phone-drag-x")).toBe("");
    // Navigation is not stuck waiting for the declined page to arrive.
    swipe(button, -120);
    await atSection(1);
  },
};

export const LiveDragAndSnapback: Story = {
  play: async ({ canvasElement }) => {
    const { main, shell, sections, atSection } = elements(canvasElement);
    const button = sections[0].querySelector("button")!;
    // An ordinary button starts both axes; the section moves before release, not just after it.
    touch(button, "touchstart", 200, 200);
    expect(touch(button, "touchmove", 200, 180).defaultPrevented).toBe(true);
    await frame();
    expect(main.scrollTop).toBe(20);
    touch(button, "touchmove", 200, 165);
    await frame();
    expect(main.scrollTop).toBe(35);
    expect(shell.dataset.sectionIndex).toBe("0");
    touch(button, "touchend", 200, 165);
    click(button);
    expect(shell.dataset.clicks).toBe("0");
    await atSection(0);

    const left = sections[0].getBoundingClientRect().left;
    touch(button, "touchstart", 240, 200);
    touch(button, "touchmove", 220, 200);
    await frame();
    expect(sections[0].getBoundingClientRect().left).toBe(left - 20);
    touch(button, "touchmove", 205, 200);
    await frame();
    expect(sections[0].getBoundingClientRect().left).toBe(left - 35);
    expect(shell.dataset.page).toBe("a");
    touch(button, "touchend", 205, 200);
    click(button);
    expect(shell.dataset.clicks).toBe("0");
    await waitFor(() => expect(main).not.toHaveAttribute("data-phone-page-drag"));
    expect(sections[0].getBoundingClientRect().left).toBe(left);
    expect(shell.dataset.page).toBe("a");

    touch(button, "touchstart", 240, 200);
    touch(button, "touchmove", 150, 200);
    await frame();
    expect(sections[0].getBoundingClientRect().left).toBe(left - 90);
    expect(shell.dataset.page).toBe("a");
    touch(button, "touchend", 150, 200);
    click(button);
    expect(shell.dataset.clicks).toBe("0");
    await waitFor(() => expect(shell.dataset.page).toBe("b"));
    await waitFor(() => expect(main).not.toHaveAttribute("data-phone-page-drag"));
    expect(sections[0].getBoundingClientRect().left).toBe(left);
    // The last page resists an outward drag but never wraps.
    touch(button, "touchstart", 240, 200);
    touch(button, "touchmove", 140, 200);
    await frame();
    expect(sections[0].getBoundingClientRect().left).toBe(left - 20);
    touch(button, "touchend", 140, 200);
    await waitFor(() => expect(main).not.toHaveAttribute("data-phone-page-drag"));
    expect(shell.dataset.page).toBe("b");
  },
};

export const ReducedMotionLiveDrag: Story = {
  play: async (context) => {
    const restore = stubReducedMotion(true);
    try { await LiveDragAndSnapback.play?.(context); }
    finally { restore(); }
  },
};

export const PointerLiveDrag: Story = {
  play: async ({ canvasElement }) => {
    const { main, shell, sections } = elements(canvasElement);
    const button = sections[0].querySelector("button")!;
    const left = sections[0].getBoundingClientRect().left;
    pointer(button, "pointerdown", 240, 200);
    pointer(button, "pointermove", 210, 200);
    await frame();
    expect(sections[0].getBoundingClientRect().left).toBe(left - 30);
    pointer(button, "pointercancel", 210, 200);
    pointer(button, "pointerup", 100, 200);
    expect(sections[0].getBoundingClientRect().left).toBe(left);
    expect(shell.dataset.page).toBe("a");
    pointer(button, "pointerdown", 240, 200);
    pointer(button, "pointermove", 150, 200);
    await frame();
    expect(sections[0].getBoundingClientRect().left).toBe(left - 90);
    pointer(button, "pointerup", 150, 200);
    click(button);
    expect(shell.dataset.clicks).toBe("0");
    await waitFor(() => expect(shell.dataset.page).toBe("b"));
    await waitFor(() => expect(main).not.toHaveAttribute("data-phone-page-drag"));
  },
};

export const LiveDragCancellation: Story = {
  play: async ({ canvasElement }) => {
    const { main, shell, sections, atSection } = elements(canvasElement);
    canvasElement.querySelector<HTMLButtonElement>('[aria-label="Next section"]')!.click();
    await atSection(1);
    const origin = main.scrollTop;
    touch(main, "touchstart", 200, 200);
    touch(main, "touchmove", 200, 230);
    expect(main.scrollTop).toBe(origin - 30);
    await frame();
    expect(shell.dataset.sectionIndex).toBe("1");
    touch(main, "touchcancel", 200, 230);
    await atSection(1);

    for (const cancel of ["touchcancel", "multitouch"]) {
      const left = sections[1].getBoundingClientRect().left;
      touch(main, "touchstart", 240, 200);
      touch(main, "touchmove", 150, 200);
      expect(sections[1].getBoundingClientRect().left).toBe(left - 90);
      if (cancel === "multitouch") touch(main, "touchmove", 150, 200, 2);
      else touch(main, "touchcancel", 150, 200);
      touch(main, "touchend", 150, 200);
      await frame();
      expect(sections[1].getBoundingClientRect().left).toBe(left);
      expect(shell.dataset.page).toBe("a");
      await atSection(1);
    }
  },
};

export const DiagonalDragDoesNotClick: Story = {
  play: async ({ canvasElement }) => {
    const { main, shell, sections, atSection } = elements(canvasElement);
    const button = sections[0].querySelector<HTMLButtonElement>("button")!;
    touch(button, "touchstart", 200, 200);
    expect(touch(button, "touchmove", 170, 170).defaultPrevented).toBe(false);
    touch(button, "touchend", 170, 170);
    click(button);
    expect(shell.dataset.clicks).toBe("0");
    expect(shell.dataset.page).toBe("a");
    expect(main).not.toHaveAttribute("data-phone-page-drag");
    await atSection(0);
    // Suppression protects against pointer-generated actions, never keyboard activation.
    button.click();
    await waitFor(() => expect(shell.dataset.clicks).toBe("1"));
  },
};

export const FramedLiveDrag: Story = {
  args: { frameFirst: true },
  play: async ({ canvasElement }) => {
    const { main, shell, sections, atSection } = elements(canvasElement);
    const iframe = canvasElement.querySelector<HTMLIFrameElement>("iframe")!;
    await waitFor(() => expect(iframe.contentDocument?.querySelector("button")).toBeTruthy());
    const button = iframe.contentDocument!.querySelector("button")!;
    const rect = iframe.getBoundingClientRect();
    const send = (type: string, dx: number, dy: number) => {
      const current = iframe.getBoundingClientRect();
      return touch(button, type, rect.left + 150 + dx - current.left, rect.top + 100 + dy - current.top);
    };
    send("touchstart", 0, 0);
    send("touchmove", 0, -20);
    await frame();
    expect(main.scrollTop).toBe(20);
    send("touchmove", 0, -35);
    await frame();
    expect(main.scrollTop).toBe(35);
    send("touchend", 0, -35);
    await atSection(0);
    const left = sections[0].getBoundingClientRect().left;
    send("touchstart", 0, 0);
    expect(send("touchmove", -30, 0).defaultPrevented).toBe(true);
    await frame();
    expect(sections[0].getBoundingClientRect().left).toBe(left - 30);
    send("touchmove", -90, 0);
    await frame();
    expect(sections[0].getBoundingClientRect().left).toBe(left - 90);
    expect(shell.dataset.page).toBe("a");
    send("touchend", -90, 0);
    click(button);
    expect(shell.dataset.clicks).toBe("0");
    await waitFor(() => expect(shell.dataset.page).toBe("b"));
    await waitFor(() => expect(main).not.toHaveAttribute("data-phone-page-drag"));
  },
};

export const SmoothSectionAnimation: Story = {
  play: async ({ canvasElement }) => {
    const restore = stubReducedMotion(false);
    try {
      const { main, shell, atSection } = elements(canvasElement);
      const changes: string[] = [];
      const positions: number[] = [];
      const observer = new MutationObserver((records) => changes.push(...records.map((record) => record.oldValue!)));
      const onScroll = () => positions.push(main.scrollTop);
      observer.observe(shell, { attributes: true, attributeFilter: ["data-section-index"], attributeOldValue: true });
      main.addEventListener("scroll", onScroll);
      try {
        canvasElement.querySelector<HTMLButtonElement>('[aria-label="Next section"]')!.click();
        await waitFor(() => expect(shell.dataset.sectionIndex).toBe("1"));
        await atSection(1);
        expect(positions.some((top) => top > 1 && top < main.scrollTop - 1)).toBe(true);
        expect(changes).toEqual(["0"]);
      } finally {
        main.removeEventListener("scroll", onScroll);
        observer.disconnect();
      }
    } finally {
      restore();
    }
  },
};

export const ReducedMotionSectionJump: Story = {
  play: async ({ canvasElement }) => {
    const restore = stubReducedMotion(true);
    try {
      const { main, shell, sections, atSection } = elements(canvasElement);
      canvasElement.querySelector<HTMLButtonElement>('[aria-label="Next section"]')!.click();
      await waitFor(() => expect(shell.dataset.sectionIndex).toBe("1"));
      // No animation: the target geometry holds on the very next read.
      const top = main.getBoundingClientRect().top + parseFloat(getComputedStyle(main).paddingTop);
      expect(Math.abs(sections[1].getBoundingClientRect().top - top)).toBeLessThanOrEqual(1);
      await atSection(1);
    } finally {
      restore();
    }
  },
};

export const PageDots: Story = {
  play: async ({ canvasElement }) => {
    const { main, shell } = elements(canvasElement);
    const first = canvasElement.querySelector<HTMLButtonElement>('[aria-label="First, page 1 of 2"]')!;
    const second = canvasElement.querySelector<HTMLButtonElement>('[aria-label="Second, page 2 of 2"]')!;
    expect(first).toHaveAttribute("aria-current", "page");
    const markerSize = (button: HTMLElement) => {
      const { width, height } = getComputedStyle(button.querySelector("span")!);
      return [width, height];
    };
    expect(markerSize(first)).toEqual(["16px", "6px"]);
    expect(markerSize(second)).toEqual(["5px", "5px"]);
    expect(getComputedStyle(second).borderRadius).toBe("50%");
    const nav = canvasElement.querySelector<HTMLElement>(".phone-position-dots")!;
    expect(nav.getBoundingClientRect().height).toBe(96);
    const dots = canvasElement.querySelectorAll<HTMLButtonElement>(".phone-position-dot:not([data-shared])");
    expect(dots.length).toBe(4); // Two pages + three sections, sharing one visible active dot.
    expect(canvasElement.querySelector<HTMLElement>('.phone-position-rail[data-axis="page"]')?.style.transform).toBe("translateX(0px)");
    second.click();
    await waitFor(() => expect(second).toHaveAttribute("aria-current", "page"));
    expect(first).not.toHaveAttribute("aria-current");
    expect(markerSize(first)).toEqual(["5px", "5px"]);
    expect(markerSize(second)).toEqual(["16px", "6px"]);
    expect(canvasElement.querySelector<HTMLElement>('.phone-position-rail[data-axis="page"]')?.style.transform).toBe("translateX(-28px)");
    pointer(main, "pointerdown", 60, 200);
    pointer(main, "pointerup", 200, 200);
    await waitFor(() => expect(shell.dataset.page).toBe("a"));
    expect(first).toHaveAttribute("aria-current", "page");
  },
};

export const FixedCenteredRails: Story = {
  args: { extraPage: true },
  play: async ({ canvasElement }) => {
    const nav = canvasElement.querySelector<HTMLElement>(".phone-position-dots")!;
    const center = () => {
      const rect = nav.getBoundingClientRect();
      return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
    };
    const rowY = center().y;
    const settled = async () => {
      await waitFor(() => {
        const active = nav.querySelector<HTMLElement>('[data-axis="page"][aria-current="page"]')!.getBoundingClientRect();
        expect(Math.abs((active.left + active.right) / 2 - center().x)).toBeLessThan(1);
        for (const dot of nav.querySelectorAll<HTMLElement>('button[data-axis="page"]')) {
          const rect = dot.getBoundingClientRect();
          expect(Math.abs((rect.top + rect.bottom) / 2 - rowY)).toBeLessThan(1);
        }
      });
    };
    await settled();
    for (const name of ["Second", "Third", "First"]) {
      nav.querySelector<HTMLButtonElement>(`[aria-label^="${name}, page"]`)!.click();
      await settled();
      expect(nav.querySelectorAll('.phone-position-rail[data-axis="section"]').length).toBe(1);
    }
    const rail = nav.querySelector<HTMLElement>('.phone-position-rail[data-axis="section"]')!;
    expect(getComputedStyle(rail).transitionProperty).toContain("transform");
    const before = rail.getBoundingClientRect().top;
    nav.querySelector<HTMLButtonElement>('[aria-label="two, section 2 of 3"]')!.click();
    await waitFor(() => expect(rail.getBoundingClientRect().top).toBeLessThan(before - 1));
    await waitFor(() => expect(Math.abs(rail.getBoundingClientRect().top - (before - 28))).toBeLessThan(1));
    await settled();
    nav.querySelector<HTMLButtonElement>('[aria-label="one, section 1 of 3"]')!.click();
    await waitFor(() => expect(Math.abs(rail.getBoundingClientRect().top - before)).toBeLessThan(1));
    await settled();
  },
};

export const FadingIndicators: Story = {
  play: async ({ canvasElement }) => {
    const { main, atSection } = elements(canvasElement);
    const indicators = canvasElement.querySelector<HTMLElement>(".phone-navigation-indicators")!;
    const section = canvasElement.querySelector<HTMLButtonElement>('[aria-label="two, section 2 of 3"]')!;
    expect(indicators.dataset.visible).toBe("true");
    await waitFor(() => expect(getComputedStyle(indicators).opacity).toBe("0"), { timeout: 4500 });
    expect(getComputedStyle(section).pointerEvents).toBe("none");
    // Hidden dots remain keyboard reachable, and focus restores their visibility.
    section.focus();
    await waitFor(() => expect(getComputedStyle(indicators).opacity).toBe("1"));
    expect(getComputedStyle(section).pointerEvents).toBe("auto");
    section.click();
    await atSection(1);
    const shared = canvasElement.querySelector<HTMLButtonElement>('[aria-current="page"]')!;
    expect(shared).toHaveAttribute("aria-description", "two, section 2 of 3");
    expect(canvasElement.querySelector<HTMLElement>('.phone-position-rail[data-axis="section"]')?.style.transform).toBe("translateY(-28px)");
    expect(document.activeElement).toBe(shared);
    shared.blur();
    await waitFor(() => expect(indicators.dataset.visible).toBe("false"), { timeout: 4500 });
    touch(main, "touchstart", 100, 200);
    await waitFor(() => expect(indicators.dataset.visible).toBe("true"));
    touch(main, "touchmove", 100, 80);
    touch(main, "touchend", 100, 80);
    await atSection(2);
    expect(canvasElement.querySelector('[aria-current="page"]')).toHaveAttribute("aria-description", "three, section 3 of 3");
  },
};

export const TappedIndicatorsFade: Story = {
  play: async ({ canvasElement }) => {
    const indicators = canvasElement.querySelector<HTMLElement>(".phone-navigation-indicators")!;
    const second = canvasElement.querySelector<HTMLButtonElement>('[aria-label="Second, page 2 of 2"]')!;
    await userEvent.click(second);
    expect(second).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(getComputedStyle(indicators).opacity).toBe("0"), { timeout: 4500 });
  },
};

export const TallSection: Story = {
  args: { tall: true },
  play: async ({ canvasElement }) => {
    const { main, shell, sections, atSection } = elements(canvasElement);
    canvasElement.querySelector<HTMLButtonElement>('[aria-label="Next section"]')!.click();
    await atSection(1);
    touch(main, "touchstart", 100, 200);
    const before = main.scrollTop;
    expect(touch(main, "touchmove", 100, 80).defaultPrevented).toBe(true);
    expect(main.scrollTop).toBe(before + 120);
    await frame();
    touch(main, "touchend", 100, 80);
    await frame();
    expect(shell.dataset.sectionIndex).toBe("1");
    for (const dy of [-120, 120]) {
      touch(main, "touchstart", 100, 200);
      expect(touch(main, "touchmove", 100, 200 + dy).defaultPrevented).toBe(true);
      touch(main, "touchend", 100, 200 + dy);
      await frame();
      expect(shell.dataset.sectionIndex).toBe("1");
    }
    touch(main, "touchstart", 100, 200);
    expect(touch(main, "touchmove", 100, -2000).defaultPrevented).toBe(true);
    await frame();
    expect(shell.dataset.sectionIndex).toBe("1");
    const bottom = main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom);
    expect(Math.abs(sections[1].getBoundingClientRect().bottom - bottom)).toBeLessThanOrEqual(1);
    touch(main, "touchend", 100, -2000);
    await frame();
    await frame();
    expect(shell.dataset.sectionIndex).toBe("1");
    touch(main, "touchstart", 100, 200);
    expect(touch(main, "touchmove", 100, 80).defaultPrevented).toBe(true);
    touch(main, "touchend", 100, 80);
    await atSection(2);
    touch(main, "touchstart", 100, 200);
    expect(touch(main, "touchmove", 100, 320).defaultPrevented).toBe(true);
    touch(main, "touchend", 100, 320);
    await atSection(1);
    touch(main, "touchstart", 100, 200);
    expect(touch(main, "touchmove", 100, 320).defaultPrevented).toBe(true);
    touch(main, "touchend", 100, 320);
    await atSection(0);
  },
};

export const LandscapeTallSection: Story = {
  ...TallSection,
  args: { tall: true, landscape: true },
};

function memoryElements(canvas: HTMLElement) {
  const main = canvas.querySelector<HTMLElement>("main")!;
  const shell = main.parentElement!;
  const dot = (name: string) => canvas.querySelector<HTMLButtonElement>(`[aria-label^="${name}, page"]`)!;
  const atSection = async (index: number) => {
    await waitFor(() => {
      expect(shell.dataset.sectionIndex).toBe(String(index));
      const sections = Array.from(main.querySelectorAll<HTMLElement>("[data-phone-section]"));
      if (index === 0) expect(main.scrollTop).toBe(0);
      else {
        const top = main.getBoundingClientRect().top + parseFloat(getComputedStyle(main).paddingTop);
        expect(Math.abs(sections[index].getBoundingClientRect().top - top)).toBeLessThanOrEqual(1);
      }
    });
    await frame();
    await frame();
    expect(shell.dataset.sectionIndex).toBe(String(index));
  };
  const swipePage = async (fromX: number, toX: number, expected: string) => {
    pointer(main, "pointerdown", fromX, 200);
    pointer(main, "pointerup", toX, 200);
    await waitFor(() => expect(shell.dataset.page).toBe(expected));
  };
  return { main, shell, dot, atSection, swipePage };
}

export const PageSectionMemory: Story = {
  render: () => <MemoryFixture />,
  play: async ({ canvasElement }) => {
    const { main, shell, dot, atSection, swipePage } = memoryElements(canvasElement);
    const nextSection = canvasElement.querySelector<HTMLButtonElement>('[aria-label="Next section"]')!;

    nextSection.click();
    await atSection(1);

    // First visit to another page starts at its top.
    dot("Second").click();
    await waitFor(() => expect(shell.dataset.page).toBe("b"));
    await atSection(0);

    for (const index of [1, 2]) {
      touch(main, "touchstart", 100, 200);
      touch(main, "touchmove", 100, 80);
      touch(main, "touchend", 100, 80);
      await atSection(index);
    }

    // A / B / A through page dots restores each page's own section.
    dot("First").click();
    await waitFor(() => expect(shell.dataset.page).toBe("a"));
    await atSection(1);

    // The same memory applies to horizontal page swipes.
    await swipePage(300, 100, "b");
    await atSection(2);
    await swipePage(100, 300, "a");
    await atSection(1);

    // A page without sections neither restores nor strands navigation.
    dot("Empty").click();
    await waitFor(() => expect(shell.dataset.page).toBe("c"));
    await waitFor(() => expect(shell.dataset.sectionIndex).toBe("0"));
    // Settings/empty pages have no sections: their ordinary content must still scroll.
    touch(main, "touchstart", 100, 200);
    expect(touch(main, "touchmove", 100, 170).defaultPrevented).toBe(true);
    expect(main.scrollTop).toBe(30);
    touch(main, "touchend", 100, 170);
    expect(main.scrollTop).toBe(30);
    dot("First").click();
    await waitFor(() => expect(shell.dataset.page).toBe("a"));
    await atSection(1);
  },
};

export const PageSectionMemoryFollowsReorderedSection: Story = {
  render: () => <MemoryFixture />,
  play: async ({ canvasElement }) => {
    const { shell, dot, atSection } = memoryElements(canvasElement);
    canvasElement.querySelector<HTMLButtonElement>('[aria-label="Next section"]')!.click();
    await atSection(1);
    dot("Second").click();
    await waitFor(() => expect(shell.dataset.page).toBe("b"));
    Array.from(canvasElement.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "Move A two last")!.click();
    dot("First").click();
    await waitFor(() => expect(shell.dataset.page).toBe("a"));
    await atSection(2);
    expect(canvasElement.querySelectorAll("[data-phone-section]")[2]).toHaveAttribute("data-phone-section", "two");
  },
};

export const CurrentSectionSurvivesReorderAndRemoval: Story = {
  render: () => <MemoryFixture />,
  play: async ({ canvasElement }) => {
    const { atSection } = memoryElements(canvasElement);
    canvasElement.querySelector<HTMLButtonElement>('[aria-label="Next section"]')!.click();
    await atSection(1);
    Array.from(canvasElement.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "Move A two last")!.click();
    await atSection(2);
    expect(canvasElement.querySelectorAll("[data-phone-section]")[2]).toHaveAttribute("data-phone-section", "two");
    Array.from(canvasElement.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "Remove A two")!.click();
    await atSection(0);
  },
};

export const PageSectionMemoryFallsBackWhenSectionRemoved: Story = {
  render: () => <MemoryFixture />,
  play: async ({ canvasElement }) => {
    const { shell, dot, atSection } = memoryElements(canvasElement);
    canvasElement.querySelector<HTMLButtonElement>('[aria-label="Next section"]')!.click();
    await atSection(1);
    dot("Second").click();
    await waitFor(() => expect(shell.dataset.page).toBe("b"));
    Array.from(canvasElement.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "Remove A two")!.click();
    dot("First").click();
    await waitFor(() => expect(shell.dataset.page).toBe("a"));
    await atSection(0);
    expect(Array.from(canvasElement.querySelectorAll("[data-phone-section]")).map((section) => section.getAttribute("data-phone-section"))).toEqual(["one", "three"]);
  },
};

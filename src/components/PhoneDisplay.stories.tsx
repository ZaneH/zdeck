import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import { page } from "@vitest/browser/context";
import { createDefaultDeck } from "../lib/deck";
import { loadPhoneDisplay, loadPhoneLogo, savePhoneDisplay, savePhoneLogo } from "../lib/phonePreferences";
import { PhoneDeck } from "./PhoneDeck";
import { PhoneDisplaySettings } from "./RemotePhoneApp";

function edgeDeck(theme: "dark" | "glass" | "subway" | "terminal", count: number) {
  const deck = createDefaultDeck();
  const page = deck.pages[0];
  const base = page.sections[0].controls;
  page.sections = [{
    ...page.sections[0],
    theme,
    controls: Array.from({ length: count }, (_, index) => ({
      ...base[index % base.length],
      id: `edge-${theme}-${index}`,
      label: `${base[index % base.length].label} ${index + 1}`,
      rowSpan: 1,
      columnSpan: 1,
    })),
  }];
  page.sections[0].controls[0].rowSpan = 2;
  return deck;
}

function EdgeFixture({ theme, count, showSectionLabels }: {
  theme: "dark" | "glass" | "subway" | "terminal";
  count: number;
  showSectionLabels: boolean;
}) {
  return <PhoneDeck
    initialDeck={edgeDeck(theme, count)}
    initialStatus="empty"
    mode="native"
    displayPreferences={{ edgeToEdge: true, showSectionLabels }}
  />;
}

const meta = {
  title: "Phone/Edge-to-edge display",
  component: EdgeFixture,
  args: { theme: "dark", count: 4, showSectionLabels: true },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof EdgeFixture>;
export default meta;
type Story = StoryObj<typeof meta>;

async function atViewport(width: number, height: number, run: () => Promise<void> | void) {
  await page.viewport(width, height);
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  await run();
}

async function verifyEdge(canvasElement: HTMLElement, columns: number, tall = false) {
  const shell = canvasElement.querySelector<HTMLElement>(".phone-shell")!;
  const main = canvasElement.querySelector<HTMLElement>(".phone-main")!;
  const section = canvasElement.querySelector<HTMLElement>("[data-phone-section]")!;
  const grid = canvasElement.querySelector<HTMLElement>(".phone-grid")!;
  const heading = canvasElement.querySelector<HTMLElement>(".section-heading")!;
  const shellRect = shell.getBoundingClientRect();
  const mainRect = main.getBoundingClientRect();
  const sectionRect = section.getBoundingClientRect();
  const gridRect = grid.getBoundingClientRect();
  expect(Math.abs(sectionRect.left - mainRect.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(sectionRect.width - mainRect.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(sectionRect.width - shellRect.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(gridRect.width - (section.dataset.appearance === "glass" ? Math.min(360, sectionRect.width) : sectionRect.width))).toBeLessThanOrEqual(1);
  expect(getComputedStyle(section).paddingLeft).toBe("0px");
  expect(getComputedStyle(section).borderTopWidth).toBe("0px");
  expect(getComputedStyle(section).borderRadius).toBe("0px");
  expect(getComputedStyle(grid).gridTemplateColumns.split(" ").length).toBe(columns);
  expect(getComputedStyle(heading).clipPath).toBe("inset(50%)");
  expect(section).toHaveAttribute("aria-labelledby", heading.id);
  expect(heading.textContent).toBeTruthy();
  expect(Math.abs(gridRect.top - sectionRect.top)).toBeLessThanOrEqual(1);
  const row = parseFloat(getComputedStyle(grid).gridTemplateRows);
  expect(row).toBeLessThanOrEqual(116);
  for (const tile of grid.querySelectorAll<HTMLElement>('[data-row-span="1"]')) {
    expect(Math.abs(tile.getBoundingClientRect().height - row)).toBeLessThanOrEqual(1);
  }
  const double = grid.querySelector<HTMLElement>('[data-row-span="2"]')!;
  expect(Math.abs(double.getBoundingClientRect().height - (row * 2 + parseFloat(getComputedStyle(grid).rowGap)))).toBeLessThanOrEqual(1);
  if (tall) {
    expect(main.scrollHeight).toBeGreaterThan(main.clientHeight);
    expect(sectionRect.height).toBeGreaterThan(mainRect.height);
  } else {
    expect(Math.abs(sectionRect.height - mainRect.height)).toBeLessThanOrEqual(1);
    expect(gridRect.bottom).toBeLessThan(sectionRect.bottom - 1);
  }
}

export const Portrait320: Story = {
  play: async ({ canvasElement }) => atViewport(320, 568, () => verifyEdge(canvasElement, 2)),
};

export const Landscape320: Story = {
  play: async ({ canvasElement }) => atViewport(568, 320, () => verifyEdge(canvasElement, 4)),
};

export const Portrait390: Story = {
  play: async ({ canvasElement }) => atViewport(390, 844, () => verifyEdge(canvasElement, 2)),
};

export const Landscape390: Story = {
  play: async ({ canvasElement }) => atViewport(844, 390, () => verifyEdge(canvasElement, 4)),
};

export const GlassPortrait: Story = {
  args: { theme: "glass" },
  play: async ({ canvasElement }) => atViewport(390, 844, () => verifyEdge(canvasElement, 4)),
};

export const SubwayLandscape: Story = {
  args: { theme: "subway" },
  play: async ({ canvasElement }) => atViewport(844, 390, () => verifyEdge(canvasElement, 4)),
};

async function verifyFramed(canvasElement: HTMLElement, width: number, height: number, columns: number) {
  await page.viewport(width, height);
  const main = canvasElement.querySelector<HTMLElement>(".phone-main")!;
  const section = canvasElement.querySelector<HTMLElement>(".phone-section")!;
  const heading = section.querySelector<HTMLElement>(".section-heading")!;
  const iframe = section.querySelector<HTMLIFrameElement>("iframe")!;
  await waitFor(() => expect(iframe.getBoundingClientRect().height).toBeGreaterThan(116));
  const mainRect = main.getBoundingClientRect();
  const sectionRect = section.getBoundingClientRect();
  const iframeRect = iframe.getBoundingClientRect();
  expect(Math.abs(sectionRect.width - mainRect.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(sectionRect.height - mainRect.height)).toBeLessThanOrEqual(1);
  expect(getComputedStyle(section).paddingLeft).toBe("0px");
  expect(getComputedStyle(heading).clipPath).toBe("inset(50%)");
  expect(section).toHaveAttribute("aria-labelledby", heading.id);
  expect(Math.abs(iframeRect.top - sectionRect.top)).toBeLessThanOrEqual(1);
  expect(iframeRect.bottom).toBeLessThanOrEqual(sectionRect.bottom + 1);
  await waitFor(() => expect(iframe.contentDocument?.querySelector(".phone-grid")).toBeTruthy());
  const inner = iframe.contentDocument!.querySelector<HTMLElement>(".phone-section")!;
  const innerRect = inner.getBoundingClientRect();
  const grid = inner.querySelector<HTMLElement>(".phone-grid")!;
  const gridRect = grid.getBoundingClientRect();
  expect(inner.dataset.phoneEdgeToEdge).toBe("true");
  expect(inner.dataset.phoneSectionLabels).toBeUndefined();
  expect(inner.style.getPropertyValue("--tile-radius")).toBe("2px");
  expect(getComputedStyle(inner).display).toBe("flex");
  expect(getComputedStyle(inner).paddingLeft).toBe("0px");
  expect(getComputedStyle(inner).borderTopWidth).toBe("0px");
  expect(Math.abs(innerRect.width - iframe.clientWidth)).toBeLessThanOrEqual(1);
  expect(Math.abs(gridRect.width - innerRect.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(gridRect.top - innerRect.top)).toBeLessThanOrEqual(1);
  expect(gridRect.bottom).toBeLessThan(innerRect.bottom - 1);
  const row = parseFloat(getComputedStyle(grid).gridTemplateRows);
  expect(row).toBe(width > height ? 100 : 116);
  for (const tile of grid.querySelectorAll<HTMLElement>('[data-row-span="1"]')) {
    expect(Math.abs(tile.getBoundingClientRect().height - row)).toBeLessThanOrEqual(1);
  }
  expect(getComputedStyle(grid).gridTemplateColumns.split(" ").length).toBe(columns);
}

export const TerminalFrame: Story = {
  args: { theme: "terminal" },
  play: async ({ canvasElement }) => verifyFramed(canvasElement, 390, 844, 2),
};

export const TerminalFrame320: Story = {
  args: { theme: "terminal" },
  play: async ({ canvasElement }) => verifyFramed(canvasElement, 320, 568, 2),
};

export const TerminalFrameLandscape: Story = {
  args: { theme: "terminal" },
  play: async ({ canvasElement }) => verifyFramed(canvasElement, 844, 390, 4),
};

function tallFramedDeck(count: number) {
  const deck = edgeDeck("terminal", count);
  const page = deck.pages[0];
  const second = page.sections[0];
  page.sections = [second, {
    ...second,
    id: "edge-second",
    name: "Second",
    controls: second.controls.slice(0, 2).map((control, index) => ({
      ...control,
      id: `edge-second-${index}`,
      label: `Second ${index + 1}`,
    })),
  }];
  return deck;
}

export const TallFramedSections: Story = {
  render: () => <PhoneDeck
    initialDeck={tallFramedDeck(14)}
    initialStatus="empty"
    mode="native"
    displayPreferences={{ edgeToEdge: true, showSectionLabels: true }}
  />,
  play: async ({ canvasElement }) => {
    await page.viewport(320, 568);
    const main = canvasElement.querySelector<HTMLElement>(".phone-main")!;
    const section = canvasElement.querySelector<HTMLElement>(".phone-section")!;
    const iframe = section.querySelector<HTMLIFrameElement>("iframe")!;
    await waitFor(() => expect(iframe.contentDocument?.querySelector(".phone-grid")).toBeTruthy());
    await waitFor(() => expect(iframe.getBoundingClientRect().height).toBeGreaterThan(main.clientHeight));
    const inner = iframe.contentDocument!.querySelector<HTMLElement>(".phone-section")!;
    const grid = inner.querySelector<HTMLElement>(".phone-grid")!;
    const tiles = inner.querySelectorAll<HTMLElement>(".control-tile");
    const lastTile = tiles[tiles.length - 1];
    expect(section.getBoundingClientRect().height).toBeGreaterThan(main.clientHeight);
    expect(grid.getBoundingClientRect().height).toBeGreaterThan(main.clientHeight);
    await waitFor(() => expect(lastTile.getBoundingClientRect().bottom).toBeLessThanOrEqual(iframe.clientHeight + 1));
    expect(lastTile.getBoundingClientRect().bottom).toBeLessThanOrEqual(section.getBoundingClientRect().height + 1);

    const sectionIndex = () => Array.from(canvasElement.querySelectorAll<HTMLElement>('.phone-position-dot[data-axis="section"]'))
      .findIndex((dot) => dot.getAttribute("aria-current") === "step");
    const swipeUp = () => {
      const touch = (type: string, y: number, count = type === "touchend" ? 0 : 1) => {
        const point = new Touch({ identifier: 1, target: main, clientX: 100, clientY: y });
        const event = new TouchEvent(type, {
          bubbles: true, cancelable: true,
          touches: Array.from({ length: count }, (_, identifier) => new Touch({ identifier, target: main, clientX: 100, clientY: y })),
          changedTouches: [point],
        });
        main.dispatchEvent(event);
        return event;
      };
      touch("touchstart", 300);
      const prevented = touch("touchmove", 180).defaultPrevented;
      touch("touchend", 180);
      return prevented;
    };

    // At the tall section's top the outer scroller, not section paging, owns the gesture.
    expect(main.scrollTop).toBe(0);
    expect(sectionIndex()).toBe(0);
    expect(swipeUp()).toBe(true);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(main.scrollTop).toBeGreaterThan(0);
    expect(sectionIndex()).toBe(0);

    // Only after the frame's last controls have scrolled into view does a swipe advance.
    main.scrollTo({ top: main.scrollHeight, behavior: "instant" });
    await waitFor(() => expect(main.scrollTop).toBeGreaterThan(0));
    expect(swipeUp()).toBe(true);
    await waitFor(() => expect(sectionIndex()).toBe(1));
  },
};

export const TallSection: Story = {
  args: { count: 12 },
  play: async ({ canvasElement }) => atViewport(320, 568, () => verifyEdge(canvasElement, 2, true)),
};

export const HiddenLabelsRemainAccessible: Story = {
  args: { showSectionLabels: false },
  play: async ({ canvasElement }) => {
    await page.viewport(390, 844);
    const heading = canvasElement.querySelector<HTMLElement>(".section-heading")!;
    const section = canvasElement.querySelector<HTMLElement>("[data-phone-section]")!;
    expect(heading).toHaveAttribute("data-labels-hidden", "true");
    expect(getComputedStyle(heading).clipPath).toBe("inset(50%)");
    expect(section).toHaveAttribute("aria-labelledby", heading.id);
    expect(heading.textContent).toBeTruthy();
  },
};

function SettingsFixture() {
  const storage = window.localStorage;
  const [logo, setLogo] = useState(() => {
    storage.removeItem("deck.phone.showLogo.v1");
    return loadPhoneLogo(storage);
  });
  const [display, setDisplay] = useState(() => {
    storage.removeItem("deck.phone.display.v1");
    return loadPhoneDisplay(storage);
  });
  return <PhoneDisplaySettings
    logo={logo}
    display={display}
    onLogoChange={(showLogo) => {
      const saved = savePhoneLogo(storage, showLogo);
      setLogo({ showLogo, error: saved ? null : "The logo preference was not saved. It only applies for this session." });
    }}
    onDisplayChange={(key, value) => {
      setDisplay((current) => {
        const next = { ...current, [key]: value };
        const saved = savePhoneDisplay(storage, next);
        return { ...next, error: saved ? null : "The display preferences were not saved. They only apply for this session." };
      });
    }}
  />;
}

export const DisplaySettings: Story = {
  render: () => <div style={{ maxWidth: 390 }}><SettingsFixture /></div>,
  play: async ({ canvasElement }) => {
    await page.viewport(390, 844);
    const boxes = Array.from(canvasElement.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    const labels = boxes[1]!;
    const edge = boxes[2]!;
    expect(labels.checked).toBe(true);
    expect(edge.checked).toBe(false);
    await userEvent.click(labels);
    await userEvent.click(edge);
    expect(labels.checked).toBe(false);
    expect(edge.checked).toBe(true);
    expect(loadPhoneDisplay(window.localStorage)).toMatchObject({ showSectionLabels: false, edgeToEdge: true, error: null });
  },
};

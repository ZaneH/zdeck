import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { cdp, page } from "@vitest/browser/context";
import { createDefaultDeck } from "../lib/deck";
import { loadPhoneDisplay, loadPhoneLogo, normalizePhoneDisplay, savePhoneDisplay, savePhoneLogo } from "../lib/phonePreferences";
import { ControlTile } from "./ControlTile";
import rawManifest from "../../plugins/home-assistant/manifest.json";
import { parsePluginManifest } from "../lib/plugin";
import { PhoneDeck } from "./PhoneDeck";
import { PhoneDisplaySettings } from "./RemotePhoneApp";

function edgeDeck(theme: "dark" | "glass" | "subway" | "terminal" | "macintosh", count: number) {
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

function EdgeFixture({ theme, count, showSectionLabels, edgeToEdge = true, multiSection = false }: {
  theme: "dark" | "glass" | "subway" | "terminal" | "macintosh";
  count: number;
  showSectionLabels: boolean;
  edgeToEdge?: boolean;
  multiSection?: boolean;
}) {
  const deck = edgeDeck(theme, count);
  if (multiSection) {
    const first = deck.pages[0].sections[0];
    deck.pages[0].sections.push({ ...first, id: "second", name: "Second" });
  }
  return <PhoneDeck
    initialDeck={deck}
    initialStatus="empty"
    mode="native"
    displayPreferences={{ edgeToEdge, showSectionLabels, showPageLabels: true }}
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

async function verifyNoPeek(canvasElement: HTMLElement) {
  const main = canvasElement.querySelector<HTMLElement>(".phone-main")!;
  const sections = canvasElement.querySelectorAll<HTMLElement>("[data-phone-section]");
  // Exercise real safe-area env() values, including the bottom strip inside the scrollport.
  const session = cdp();
  try {
    for (const [width, height] of [[390, 844], [844, 390]]) {
      const insets = width < height ? { top: 20, bottom: 34, left: 0, right: 0 } : { top: 0, bottom: 21, left: 44, right: 44 };
      await session.send("Emulation.setSafeAreaInsetsOverride", { insets });
      await atViewport(width, height, async () => {
        const frame = sections[0].querySelector("iframe");
        if (frame) {
          await waitFor(() => expect(frame.contentDocument?.querySelector(".phone-grid")).toBeTruthy());
          await waitFor(() => expect(frame.getBoundingClientRect().height).toBeGreaterThan(116));
        }
        await waitFor(() => {
          const rect = main.getBoundingClientRect();
          expect(main.scrollTop).toBe(0);
          expect(sections[1].getBoundingClientRect().top).toBeGreaterThanOrEqual(rect.bottom);
          const sectionRect = sections[0].getBoundingClientRect();
          if (sections[0].dataset.phoneEdgeToEdge === "true") {
            expect(Math.abs(sectionRect.left - rect.left)).toBeLessThanOrEqual(1);
            expect(Math.abs(sectionRect.right - rect.right)).toBeLessThanOrEqual(1);
            const controlsRect = sections[0].querySelector("iframe, .phone-grid")!.getBoundingClientRect();
            expect(controlsRect.left).toBeGreaterThanOrEqual(rect.left + insets.left);
            expect(controlsRect.right).toBeLessThanOrEqual(rect.right - insets.right);
          } else {
            expect(sectionRect.left).toBeGreaterThanOrEqual(rect.left + insets.left);
            expect(sectionRect.right).toBeLessThanOrEqual(rect.right - insets.right);
          }
          expect(parseFloat(getComputedStyle(sections[0]).paddingBottom)).toBeGreaterThanOrEqual(insets.bottom);
        });
      });
    }
  } finally {
    await session.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, bottom: 0, left: 0, right: 0 } });
  }
}

export const DefaultSectionsNoPeek: Story = {
  args: { multiSection: true, count: 2 },
  play: async ({ canvasElement }) => verifyNoPeek(canvasElement),
};
export const SubwaySectionsNoPeek: Story = {
  ...DefaultSectionsNoPeek, args: { ...DefaultSectionsNoPeek.args, theme: "subway" },
};
export const MacintoshPageHeader: Story = {
  render: () => {
    const deck = edgeDeck("macintosh", 4);
    deck.theme = "macintosh";
    return <PhoneDeck initialDeck={deck} initialStatus="loaded" mode="native"
      displayPreferences={{ edgeToEdge: false, showSectionLabels: false, showPageLabels: true }} />;
  },
  play: async ({ canvasElement }) => {
    for (const [width, height] of [[390, 844], [844, 390]]) {
      await atViewport(width, height, () => {
        const header = canvasElement.querySelector<HTMLElement>(".phone-page-heading")!;
        const title = header.querySelector<HTMLElement>("h1")!;
        expect(title).toBeVisible();
        expect(getComputedStyle(title).fontSize).toBe("13px");
        expect(getComputedStyle(header).borderTopWidth).toBe("1px");
        for (const pseudo of ["::before", "::after"]) {
          expect(getComputedStyle(title, pseudo).backgroundImage).toContain("repeating-linear-gradient");
        }
        expect(header.querySelector("button, input")).toBeNull();
        expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
      });
    }
  },
};

export const MacintoshSectionsNoPeek: Story = {
  ...DefaultSectionsNoPeek, args: { ...DefaultSectionsNoPeek.args, theme: "macintosh" },
};
export const FramedSectionsNoPeek: Story = {
  ...DefaultSectionsNoPeek, args: { ...DefaultSectionsNoPeek.args, theme: "terminal" },
};
export const DefaultNormalSectionsNoPeek: Story = {
  ...DefaultSectionsNoPeek, args: { ...DefaultSectionsNoPeek.args, edgeToEdge: false },
};
export const SubwayNormalSectionsNoPeek: Story = {
  ...SubwaySectionsNoPeek, args: { ...SubwaySectionsNoPeek.args, edgeToEdge: false },
};
export const FramedNormalSectionsNoPeek: Story = {
  ...FramedSectionsNoPeek, args: { ...FramedSectionsNoPeek.args, edgeToEdge: false },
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
    displayPreferences={{ edgeToEdge: true, showSectionLabels: true, showPageLabels: true }}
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

export const TallFramedSafeAreaSections: Story = {
  ...TallFramedSections,
  play: async (context) => {
    const session = cdp();
    try {
      await session.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 20, bottom: 34 } });
      await TallFramedSections.play!(context);
    } finally {
      await session.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, bottom: 0 } });
    }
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

function LabelToggleFixture({ theme }: { theme: "glass" | "subway" }) {
  const [display, setDisplay] = useState({ edgeToEdge: false, showSectionLabels: true, showPageLabels: true });
  const deck = edgeDeck(theme, 4);
  deck.pages[0].sections[0].name = deck.pages[0].name;
  return <>
    <PhoneDisplaySettings logo={{ showLogo: true, error: null }} display={{ ...display, error: null }}
      onLogoChange={() => {}} onDisplayChange={(key, value) =>
        setDisplay(current => normalizePhoneDisplay({ ...current, [key]: value }))} />
    <PhoneDeck initialDeck={deck} initialStatus="loaded" mode="native" displayPreferences={display} />
  </>;
}

export const GlassLabelToggle: Story = {
  render: () => <LabelToggleFixture theme="glass" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const heading = canvasElement.querySelector<HTMLElement>(".section-heading")!;
    const section = heading.closest("section")!;
    const title = canvasElement.querySelector(".phone-page-heading h1")!;
    expect(heading.textContent).toBe(title.textContent);
    expect(getComputedStyle(heading).clipPath).toBe("none");
    for (const hidden of [true, false, true, false]) {
      await userEvent.click(canvas.getByRole("checkbox", { name: "Show section labels" }));
      expect(getComputedStyle(heading).clipPath).toBe(hidden ? "inset(50%)" : "none");
      expect(section).toHaveAccessibleName(heading.textContent!);
      expect(title).toBeVisible();
      if (hidden) {
        expect(heading.getBoundingClientRect().height).toBe(1);
        expect(getComputedStyle(heading).padding).toBe("0px");
      }
    }
  },
};

export const SubwayLabelToggle: Story = {
  ...GlassLabelToggle,
  render: () => <LabelToggleFixture theme="subway" />,
};

function SettingsFixture() {
  const storage = window.localStorage;
  const [logo, setLogo] = useState(() => loadPhoneLogo(storage));
  const [display, setDisplay] = useState(() => loadPhoneDisplay(storage));
  return <PhoneDisplaySettings
    logo={logo}
    display={display}
    onLogoChange={(showLogo) => {
      const saved = savePhoneLogo(storage, showLogo);
      setLogo({ showLogo, error: saved ? null : "The logo preference was not saved. It only applies for this session." });
    }}
    onDisplayChange={(key, value) => {
      setDisplay((current) => {
        const next = normalizePhoneDisplay({ ...current, [key]: value });
        const saved = savePhoneDisplay(storage, next);
        return { ...next, error: saved ? null : "The display preferences were not saved. They only apply for this session." };
      });
    }}
  />;
}

function ReopenSettingsFixture() {
  const [instance, setInstance] = useState(() => {
    window.localStorage.removeItem("deck.phone.showLogo.v1");
    window.localStorage.removeItem("deck.phone.display.v1");
    return 0;
  });
  return <div className="remote-app" style={{ maxWidth: 390 }}>
    <main className="phone-main">
      <SettingsFixture key={instance} />
      <button type="button" onClick={() => setInstance(instance + 1)}>Reopen settings</button>
    </main>
  </div>;
}

export const SubwayReadingRefresh: Story = {
  render: () => <div style={{ width: 390, maxWidth: "100%" }}>
    {(["light", "dark"] as const).map((tone) => <section key={tone} className="phone-section" data-appearance="subway" data-subway-tone={tone}>
      <div className="phone-grid">
        <ControlTile control={{ id: `reading-${tone}`, label: "Hall temperature", action: "plugin", pluginId: "home-assistant", pluginAction: "temperature", pluginArgs: { entity: 7 }, presentation: "value" }}
          plugins={{ "home-assistant": { status: "connected", manifest: parsePluginManifest(rawManifest)!, lastError: null, state: {} } }}
          variant="phone" appearance="subway" semantics="remote" volume={0} onRefresh={async () => {}} />
      </div>
    </section>)}
  </div>,
  play: async ({ canvasElement }) => {
    await page.viewport(390, 844);
    const session = cdp();
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    try {
      for (const [index, refresh] of Array.from(canvasElement.querySelectorAll<HTMLButtonElement>(".reading-refresh")).entries()) {
        refresh.id = `subway-refresh-${index}`;
        const { nodes } = await session.send("DOM.getFlattenedDocument", { depth: -1, pierce: true });
        const node = nodes.find((item: { attributes?: string[] }) => item.attributes?.includes(refresh.id))!;
        try {
          await session.send("CSS.forcePseudoState", { nodeId: node.nodeId, forcedPseudoClasses: ["hover", "active", "focus-visible"] });
          const tile = refresh.closest<HTMLElement>(".control-tile")!;
          const rect = refresh.getBoundingClientRect();
          const tileRect = tile.getBoundingClientRect();
          const style = getComputedStyle(refresh);
          expect(rect.width).toBe(44);
          expect(style.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
          expect(style.filter).toBe("brightness(0.9)");
          expect(style.outlineStyle).toBe("solid");
          expect(rect.top).toBeGreaterThanOrEqual(tileRect.top + parseFloat(getComputedStyle(tile).borderTopWidth));
          expect(rect.right).toBeLessThanOrEqual(tileRect.right - parseFloat(getComputedStyle(tile).borderRightWidth));
        } finally {
          await session.send("CSS.forcePseudoState", { nodeId: node.nodeId, forcedPseudoClasses: [] });
        }
        refresh.focus();
        await userEvent.keyboard("{Enter}");
        await waitFor(() => expect(refresh).toBeEnabled());
      }
    } finally {
      await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await session.send("CSS.disable");
      await session.send("DOM.disable");
    }
  },
};

export const DisplaySettings: Story = {
  render: () => <ReopenSettingsFixture />,
  play: async ({ canvasElement }) => {
    await page.viewport(390, 844);
    expect(getComputedStyle(canvasElement.querySelector(".phone-main")!).paddingBottom).toBe("44px");
    const boxes = () => Array.from(canvasElement.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    const edge = boxes()[1]!;
    const labels = boxes()[2]!;
    expect(labels.checked).toBe(true);
    expect(edge.checked).toBe(false);
    await userEvent.click(edge);
    expect(labels.checked).toBe(false);
    expect(labels).toBeDisabled();
    expect(getComputedStyle(labels).cursor).toBe("not-allowed");
    expect(getComputedStyle(labels.closest("label")!).cursor).toBe("not-allowed");
    expect(edge.checked).toBe(true);
    expect(loadPhoneDisplay(window.localStorage)).toMatchObject({ showSectionLabels: false, edgeToEdge: true, error: null });
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Reopen settings" }));
    expect(boxes()[1]).toBeChecked();
    expect(boxes()[2]).not.toBeChecked();
    expect(boxes()[2]).toBeDisabled();
    await userEvent.click(boxes()[1]);
    expect(boxes()[2]).toBeEnabled();
    expect(boxes()[2]).not.toBeChecked();
    await userEvent.click(boxes()[2]);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Reopen settings" }));
    expect(boxes()[1]).not.toBeChecked();
    expect(boxes()[2]).toBeChecked();
    expect(boxes()[2]).toBeEnabled();
  },
};

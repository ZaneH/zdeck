import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent, waitFor, within } from "storybook/test";
import { createDefaultDeck, setCustomTheme } from "../src/lib/deck";
import { THEMES, type Theme } from "../src/lib/types";
import { loadPhoneDisplay, PHONE_DISPLAY_DEFAULTS } from "../src/lib/phonePreferences";
import type { RemotePhoneController } from "../src/lib/useRemotePhone";
import type { RuntimeTheme } from "../src/lib/runtimeThemes";
import { validateThemePackage } from "../src/lib/themePackage";
import { validateThemePresentation, presentationProfiles } from "../src/lib/themePresentation";
import { VALIDATOR_VERSION } from "../src/lib/themeAssetDescriptor";
import sample from "./fixtures/theme-packages/midnight-maze.json";
import "../src/styles.css";

const fixture = vi.hoisted(() => ({ remote: {} as RemotePhoneController, themes: [] as RuntimeTheme[] }));
vi.mock("../src/lib/useRemotePhone", () => ({ useRemotePhone: () => fixture.remote }));
vi.mock("../src/lib/useRemoteThemeCatalog", () => ({ useRemoteThemeCatalog: () => ({
  themes: fixture.themes, rows: [], error: null, retry: () => {}, pending: false,
}) }));
import { PhoneDeck } from "../src/components/PhoneDeck";
import { PhoneDisplaySettings, RemotePhoneApp } from "../src/components/RemotePhoneApp";

const pkg = validateThemePackage(sample)!;
const reference = { id: pkg.id, version: pkg.version, digest: "a".repeat(64) };
const custom: RuntimeTheme = {
  kind: "prepared", package: pkg, reference,
  descriptor: {
    schema: 1, reference, validatorVersion: VALIDATOR_VERSION, package: pkg,
    presentation: validateThemePresentation(structuredClone(presentationProfiles.glass))!,
    // Even hostile package heading CSS stays in the control frame, outside trusted headings.
    css: ".section-heading { display: none !important; }", urls: [], assets: [], licenseText: "MIT\n",
  },
  load: async () => new Uint8Array(),
};

function makeDeck(theme: Theme | "custom") {
  let deck = createDefaultDeck();
  deck.theme = theme === "custom" ? pkg.appearance.base : theme;
  deck.pages = [deck.pages[0]];
  const page = deck.pages[0];
  page.sections[0].name = page.name;
  page.sections.push({ ...page.sections[0], id: "different", name: "Different section" });
  if (theme === "custom") deck = setCustomTheme(deck, reference, pkg.appearance.base);
  return deck;
}

function Preview({ deck }: { deck: ReturnType<typeof makeDeck> }) {
  const [display, setDisplay] = useState(PHONE_DISPLAY_DEFAULTS);
  return <>
    <PhoneDisplaySettings logo={{ showLogo: true, error: null }} display={{ ...display, error: null }}
      onLogoChange={() => {}} onDisplayChange={(key, value) =>
        setDisplay(current => ({ ...current, [key]: value }))} />
    <PhoneDeck initialDeck={deck} initialStatus="loaded" mode="native" installedThemes={fixture.themes} displayPreferences={display} />
  </>;
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.removeItem("deck.phone.display.v1");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.removeItem("deck.phone.display.v1");
  vi.unstubAllGlobals();
});

for (const renderer of ["PhoneDeck", "RemotePhoneApp"] as const) {
  describe(renderer, () => {
    for (const theme of [...THEMES, "custom"] as const) {
      it(`${theme}: toggles both same-name and distinct headings, preserving names and page titles`, async () => {
        const deck = makeDeck(theme);
        fixture.themes = theme === "custom" ? [custom] : [];
        fixture.remote = {
          phase: "active", deck, plugins: {}, revision: 1, pageId: deck.pages[0].id,
          externalThemes: [], preparedThemes: [], themeError: null, invite: null, pairingError: null,
          statusText: "", busyControlId: null, result: null, resultKind: "none", activity: [], warning: null,
          submitPairing: vi.fn(), cancelPairing: vi.fn(), disconnect: vi.fn(), press: vi.fn(),
          commitVolume: vi.fn(), setPage: vi.fn(), refreshValue: vi.fn(),
        };
        const render = () => renderer === "PhoneDeck" ? <Preview deck={deck} /> : <RemotePhoneApp initialInvite={null} />;
        await act(async () => root.render(render()));
        const canvas = within(host);
        const click = async (element: HTMLElement) => act(async () => { await userEvent.click(element); });
        const settings = async () => {
          if (renderer === "RemotePhoneApp") {
            await click(canvas.getByRole("button", { name: "Settings" }));
            expect(canvas.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
          }
        };
        const controls = async () => {
          if (renderer === "RemotePhoneApp") await click(canvas.getByRole("button", { name: deck.pages[0].name }));
        };
        const verify = (hidden: boolean, pageHidden = false) => {
          const sections = host.querySelectorAll<HTMLElement>("section[data-phone-section]");
          expect(sections.length).toBe(2);
          for (const section of sections) {
            const heading = section.querySelector<HTMLElement>(":scope > .section-heading")!;
            expect(section).toHaveAccessibleName(heading.textContent!);
            const style = getComputedStyle(heading);
            expect(style.clipPath).toBe(hidden ? "inset(50%)" : "none");
            if (hidden) {
              expect(heading.getBoundingClientRect().width).toBe(1);
              expect(heading.getBoundingClientRect().height).toBe(1);
              expect(style.padding).toBe("0px");
              expect(style.position).toBe("absolute");
            } else expect(heading.getBoundingClientRect().height).toBeGreaterThan(1);
          }
          expect(getComputedStyle(host.querySelector(".phone-page-heading")!).display === "none").toBe(pageHidden);
          expect(host.querySelector(".phone-page-heading h1")!.textContent).toBe(deck.pages[0].name);
        };
        if (theme === "custom") {
          await waitFor(() => {
            const frame = host.querySelector("iframe")!;
            expect(frame.contentDocument?.querySelector(".phone-grid")).toBeTruthy();
            expect(Array.from(frame.contentDocument!.querySelectorAll("style"))
              .some(style => style.textContent?.includes(".section-heading { display: none !important; }"))).toBe(true);
          });
        }
        verify(false);
        for (const show of [false, true, false, true]) {
          await settings();
          await click(canvas.getByRole("checkbox", { name: "Show section labels" }));
          await controls();
          verify(!show);
          if (renderer === "RemotePhoneApp") expect(loadPhoneDisplay(localStorage).showSectionLabels).toBe(show);
        }
        if (renderer === "RemotePhoneApp") {
          await act(async () => { root.unmount(); root = createRoot(host); root.render(render()); });
          verify(false);
        }
        for (const show of [false, true, false]) {
          await settings();
          await click(canvas.getByRole("checkbox", { name: "Show page labels" }));
          await controls();
          verify(false, !show);
          expect(host.querySelector("[data-phone-edge-to-edge]")).toBeNull();
          if (renderer === "RemotePhoneApp") {
            expect(loadPhoneDisplay(localStorage).showPageLabels).toBe(show);
            await act(async () => { root.unmount(); root = createRoot(host); root.render(render()); });
            verify(false, !show);
          }
        }
        await settings();
        await click(canvas.getByRole("checkbox", { name: "Show section labels" }));
        await controls();
        verify(true, true);
        expect(host.querySelector("[data-phone-edge-to-edge]")).toBeNull();
        const layout = () => {
          const main = host.querySelector<HTMLElement>(".phone-main")!;
          const section = host.querySelector<HTMLElement>("[data-phone-section]")!;
          return { main: getComputedStyle(main), section: getComputedStyle(section),
            inset: section.getBoundingClientRect().left - main.getBoundingClientRect().left };
        };
        for (const [name, removeOuterSpacing, fullWidthBackgrounds] of [
          ["Full-width section backgrounds", false, true],
          ["Remove outer spacing", true, true],
          ["Full-width section backgrounds", true, false],
          ["Remove outer spacing", false, false],
        ] as const) {
          await settings();
          await click(canvas.getByRole("checkbox", { name }));
          for (const label of ["Show page labels", "Show section labels"]) expect(canvas.getByRole("checkbox", { name: label })).toBeEnabled();
          await controls();
          verify(true, true);
          const measured = layout();
          expect(parseFloat(measured.main.gap) === 0).toBe(removeOuterSpacing);
          expect(Math.abs(measured.inset) < 1).toBe(removeOuterSpacing || fullWidthBackgrounds);
          if (fullWidthBackgrounds) {
            expect(measured.section.borderRadius).toBe("0px");
            expect(parseFloat(measured.section.paddingLeft) === 0).toBe(removeOuterSpacing);
          }
          if (renderer === "RemotePhoneApp") {
            expect(loadPhoneDisplay(localStorage)).toMatchObject({ removeOuterSpacing, fullWidthBackgrounds });
            await act(async () => { root.unmount(); root = createRoot(host); root.render(render()); });
            verify(true, true);
            expect(Math.abs(layout().inset) < 1).toBe(removeOuterSpacing || fullWidthBackgrounds);
          }
        }
        // Layout choices never force labels off.
        await settings();
        for (const name of ["Remove outer spacing", "Full-width section backgrounds", "Show page labels", "Show section labels"]) {
          await click(canvas.getByRole("checkbox", { name }));
        }
        await controls();
        verify(false);
      });
    }
  });
}

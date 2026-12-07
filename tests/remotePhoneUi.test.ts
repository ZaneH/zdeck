import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createDefaultDeck, setCustomTheme } from "../src/lib/deck";
import type { RuntimeTheme, RuntimeThemeRow } from "../src/lib/runtimeThemes";
import subway from "../src/themes/subway.json";
import { validateThemePackage } from "../src/lib/themePackage";
import { referenceKey } from "../src/lib/customThemes";

const fixture = vi.hoisted(() => ({
  remote: {} as Record<string, unknown>,
  showSettings: false,
  updateCheck: null as null | { status: string; message?: string },
  navigation: {} as { pageId: string; pageIds: string[]; sectionIds: string[]; onPageChange: (id: string) => void },
  catalog: {
    rows: [] as RuntimeThemeRow[],
    themes: [] as RuntimeTheme[],
    error: null as string | null,
    retry: (() => {}) as () => void,
    pending: false,
  },
  catalogInput: null as null | {
    legacy: { reference: { id: string; version: string; digest: string } }[];
    hints: { reference: { id: string; version: string; digest: string } }[];
    enabled: boolean;
    authorityKey: string;
  },
}));
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>();
  return { ...react, useState: (initial: unknown) => {
    if (initial === false) return [fixture.showSettings, (value: boolean) => { fixture.showSettings = value; }];
    if (initial === undefined && fixture.updateCheck) return [fixture.updateCheck, () => {}];
    return react.useState(initial);
  } };
});
vi.mock("../src/components/phoneNavigation", async (original) => {
  const navigation = await original<typeof import("../src/components/phoneNavigation")>();
  return { ...navigation, usePhoneNavigation: (options: Parameters<typeof navigation.usePhoneNavigation>[0]) => {
    fixture.navigation = options;
    return navigation.usePhoneNavigation(options);
  } };
});
vi.mock("../src/lib/useRemotePhone", () => ({ useRemotePhone: () => fixture.remote }));
vi.mock("../src/lib/useRemoteThemeCatalog", () => ({
  useRemoteThemeCatalog: (
    legacy: { reference: { id: string; version: string; digest: string } }[],
    hints: { reference: { id: string; version: string; digest: string } }[],
    enabled: boolean,
    authorityKey: string,
  ) => {
    fixture.catalogInput = { legacy, hints, enabled, authorityKey };
    return fixture.catalog;
  },
}));
import { RemotePhoneApp } from "../src/components/RemotePhoneApp";

const deck = createDefaultDeck();
const makeRemote = (overrides: Record<string, unknown> = {}) => ({
  phase: "active", deck, plugins: {}, revision: 1, pageId: "page_media",
  externalThemes: [], preparedThemes: [], themeError: null,
  invite: null, pairingError: null, statusText: "", busyControlId: null,
  result: null, resultKind: "none", activity: [], warning: null,
  submitPairing: vi.fn(), cancelPairing: vi.fn(), disconnect: vi.fn(), press: vi.fn(),
  commitVolume: vi.fn(), setPage: vi.fn(), refreshValue: vi.fn(),
  ...overrides,
});
const tileClass = (html: string, action: string) =>
  html.match(new RegExp(`class="([^"]*)"[^>]*data-action="${action}"`))?.[1] ?? "";
const buttonFor = (html: string, text: string) => {
  const end = html.indexOf(`>${text}</button>`);
  return end < 0 ? "" : html.slice(html.lastIndexOf("<button", end), end + text.length + 10);
};

describe("remote phone command gating", () => {
  beforeEach(() => {
    fixture.showSettings = false;
    fixture.updateCheck = null;
    fixture.catalog = { rows: [], themes: [], error: null, retry: vi.fn(), pending: false };
    fixture.catalogInput = null;
    vi.stubGlobal("window", { location: { protocol: "https:" } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("restores the generated or applied name on a new phone UI mount", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    vi.stubGlobal("window", { location: { protocol: "https:" }, localStorage: storage });
    fixture.remote = makeRemote({ phase: "unpaired", deck: null });
    const render = () => renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    const html = render();
    const name = values.get("deck.phone.name.v1");
    expect(name).toMatch(/^Phone · [A-HJ-NP-Z2-9]{4}$/);
    expect(html).toContain(`value="${name}"`);
    expect(render()).toContain(`value="${name}"`);
    storage.setItem("deck.phone.name.v1", "Kitchen phone");
    expect(render()).toContain('value="Kitchen phone"');
  });

  it("shows name read/write failures inline while leaving pairing available", () => {
    fixture.remote = makeRemote({ phase: "unpaired", deck: null });
    for (const localStorage of [undefined,
      { getItem: () => { throw new Error("blocked"); }, setItem: () => {} },
      { getItem: () => null, setItem: () => { throw new Error("full"); } },
      { getItem: () => "", setItem: () => {} },
    ]) {
      vi.stubGlobal("window", { location: { protocol: "https:" }, localStorage });
      const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
      expect(html).toMatch(/role="alert">The device name (could not be loaded|was not saved)/);
      expect(html).toMatch(/value="Phone · [A-HJ-NP-Z2-9]{4}"/);
      expect(html).toContain('class="button primary">Request approval</button>');
    }
  });

  it("puts Settings on the final swipe page, not below the controls, and returns to the deck", () => {
    fixture.remote = makeRemote({ activity: [{ id: "entry", label: "Test action", state: "confirmed", message: "Delivered" }] });
    const render = () => renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    const controls = render();
    expect(controls).not.toContain('id="phone-activity-heading"');
    expect(controls).not.toContain("Delivered");
    expect(controls).toContain("Settings</button>");
    const settingsId = fixture.navigation.pageIds.at(-1)!;
    expect(settingsId).toBe("__zdeck_settings__");
    expect(fixture.navigation.pageIds.slice(0, -1)).toEqual(deck.pages.map((page) => page.id));
    fixture.navigation.onPageChange(settingsId);
    const settings = render();
    expect(settings).toContain("<h1>Settings</h1>");
    expect(settings).toContain('aria-current="page">Settings</button>');
    expect(settings).toContain(`aria-label="Settings, page ${deck.pages.length + 1} of ${deck.pages.length + 1}"`);
    expect(settings).toContain('<section class="settings-card" aria-labelledby="phone-activity-heading">');
    expect(settings).toContain('<h2 id="phone-activity-heading">Activity</h2>');
    expect(settings).toContain("Delivered");
    expect(settings).not.toContain('class="control-tile');
    expect(fixture.navigation.sectionIds).toEqual([]);
    expect(fixture.remote.setPage).not.toHaveBeenCalled();
    fixture.navigation.onPageChange(deck.pages[0].id);
    expect(fixture.remote.setPage).toHaveBeenCalledWith(deck.pages[0].id);
    expect(render()).not.toContain('id="phone-activity-heading"');
  });

  it("shows the logo by default and provides a saved display option on Settings", () => {
    fixture.remote = makeRemote();
    const render = () => renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(render()).toContain('class="phone-brand"');
    expect(render()).toContain('aria-label="Page and section navigation"');
    fixture.showSettings = true;
    expect(render()).toContain("Show zDeck logo");
    expect(render()).toMatch(/type="checkbox"[^>]*checked=""/);
    vi.stubGlobal("window", { location: { protocol: "https:" }, localStorage: { getItem: () => "false" } });
    const hidden = render();
    expect(hidden).not.toContain('class="phone-brand"');
    expect(hidden).toContain("Show zDeck logo");
    expect(hidden).toContain('class="phone-header remote-header" hidden=""');
  });

  it("applies independent layout choices only to active control pages", () => {
    fixture.remote = makeRemote();
    const storage = {
      getItem: (key: string) => key === "deck.phone.display.v1"
        ? '{"showPageLabels":false,"showSectionLabels":false,"removeOuterSpacing":true,"fullWidthBackgrounds":true}'
        : key === "deck.phone.showLogo.v1" ? "false" : null,
      setItem: () => {},
    };
    vi.stubGlobal("window", { location: { protocol: "https:" }, localStorage: storage });
    const render = () => renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    const controls = render();
    expect(controls).toContain('data-phone-edge-to-edge="true"');
    expect(controls).toContain('class="phone-header remote-header" hidden=""');
    expect(controls).toContain('<div class="phone-page-heading" hidden="">');
    expect(controls).toContain('data-labels-hidden="true"');
    expect(controls).not.toContain('class="phone-brand"');

    fixture.showSettings = true;
    const settings = render();
    expect(settings).not.toContain('data-phone-edge-to-edge="true"');
    expect(settings).toContain("Show section labels");
    expect(settings).not.toContain("Edge-to-edge controls");
    expect(settings).not.toContain('data-phone-remove-spacing="true"');
    expect(settings).not.toContain('data-phone-full-width="true"');
    expect(settings).not.toContain('type="checkbox" disabled=""');
    expect(settings).toContain("Remove outer spacing");
    expect(settings).toContain("Full-width section backgrounds");
    expect(settings).toMatch(/<input type="checkbox" checked=""\/>[\s\S]*?<span>Remove outer spacing<\/span>/);
    expect(settings).toMatch(/<input type="checkbox" checked=""\/>[\s\S]*?<span>Full-width section backgrounds<\/span>/);
  });

  it("reports malformed display storage without blocking active controls", () => {
    fixture.remote = makeRemote();
    vi.stubGlobal("window", { location: { protocol: "https:" }, localStorage: {
      getItem: (key: string) => key === "deck.phone.display.v1" ? "not-json" : null,
      setItem: () => {},
    } });
    const controls = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(controls).not.toContain('data-phone-edge-to-edge="true"');
    expect(controls).toContain('class="control-tile');
    fixture.showSettings = true;
    const settings = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(settings).toContain("The display preferences could not be loaded. Using the defaults for this session.");
  });

  it("offers an empty Activity section on Settings before the first command", () => {
    fixture.remote = makeRemote();
    fixture.showSettings = true;
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain("No activity yet.");
    expect(html).toContain('<h2 id="phone-activity-heading">Activity</h2>');
    expect(html).not.toContain('class="control-tile');
  });

  it("keeps other controls safely disabled without dimming while a volume slider is in flight", () => {
    fixture.remote = makeRemote({ busyControlId: "ctl_volume" });
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(tileClass(html, "volume")).not.toContain("is-disabled");
    expect(tileClass(html, "media-play-pause")).toContain("is-disabled");
    expect(tileClass(html, "media-play-pause")).toContain("is-transient-disabled");
  });

  it("uses the shared narrow Glass slider geometry on the actual remote phone", () => {
    const saved = structuredClone(deck);
    const page = saved.pages.find(page => page.id === "page_media")!;
    page.sections[0].theme = "glass";
    const volume = page.sections[0].controls.find(control => control.action === "volume")!;
    Object.assign(volume, { columnSpan: 4, rowSpan: 1 });
    fixture.remote = makeRemote({ deck: saved });
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain('class="remote-app" data-state="active" data-appearance="glass"');
    expect(html).toContain('--column-span:1;--row-span:2');
    expect(html).toContain('data-column-span="4" data-row-span="1" data-shape="slider"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(volume).toMatchObject({ columnSpan: 4, rowSpan: 1 });
  });

  it("applies the Glass dial minimum on the remote without rewriting the saved one-cell layout", () => {
    const saved = structuredClone(deck);
    const page = saved.pages.find(page => page.id === "page_media")!;
    page.sections[0].theme = "glass";
    const volume = page.sections[0].controls.find(control => control.action === "volume")!;
    Object.assign(volume, { presentation: "dial", columnSpan: 1, rowSpan: 1 });
    fixture.remote = makeRemote({ deck: saved });
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain('--column-span:2;--row-span:2');
    expect(html).toContain('data-column-span="1" data-row-span="1" data-shape="module"');
    expect(html).toContain('class="dial-face" role="slider" tabindex="0" aria-label="Volume"');
    expect(volume).toMatchObject({ presentation: "dial", columnSpan: 1, rowSpan: 1 });
  });

  it("does not append routine volume instructions to the section scroller", () => {
    fixture.remote = makeRemote();
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).not.toContain("Volume sliders set a target level");
    expect(html).not.toContain("remote-target-note");
    expect(html).toContain("Target value for Volume");
  });

  it("keeps other controls safely disabled without dimming during a button action", () => {
    fixture.remote = makeRemote({ busyControlId: "ctl_media_pause" });
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    for (const action of ["volume", "media-play-pause"]) {
      expect(tileClass(html, action)).toContain("is-disabled");
    }
    expect(tileClass(html, "volume")).toContain("is-transient-disabled");
    expect(tileClass(html, "media-play-pause")).toContain("is-busy");
    expect(html).toMatch(/type="range"[^>]*disabled=""/);
  });

  it("keeps controls visibly disabled when the connection is unavailable", () => {
    fixture.remote = makeRemote({ phase: "disconnected", busyControlId: "ctl_volume" });
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    for (const action of ["volume", "media-play-pause"]) {
      expect(tileClass(html, action)).toContain("is-disabled");
      expect(tileClass(html, action)).not.toContain("is-transient-disabled");
    }
  });

  it("renders the same declared third-party choices and app-following styles on the remote phone", () => {
    const pkg = validateThemePackage({ ...subway, id: "vendor-theme", name: "Vendor theme" })!;
    const reference = { id: pkg.id, version: pkg.version, digest: "a".repeat(64) };
    const themed = setCustomTheme(structuredClone(deck), reference, "subway");
    const installed = { package: pkg, reference, source: JSON.stringify(pkg) };
    fixture.catalog.themes = [installed];
    for (const appAppearance of ["light", "dark"] as const) {
      fixture.remote = makeRemote({ deck: themed, pageId: themed.pages[0].id, externalThemes: [installed],
        themeSettings: { values: { [referenceKey(reference)]: { appearance: "match" } }, appAppearance } });
      const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
      expect(html).toContain(`color-scheme:${appAppearance}`);
      expect(html).toContain(`--bg:${appAppearance === "dark" ? "#000000" : "#ffffff"}`);
      expect(html).not.toContain("data-subway-tone");
    }
  });

  it("hydrates only the deck's own references and keeps a pending verified theme quiet", () => {
    const themeReference = { id: "midnight-maze", version: "0.1.0", digest: "a".repeat(64) };
    const otherReference = { ...themeReference, digest: "b".repeat(64) };
    const themed = setCustomTheme(structuredClone(deck), themeReference, "dark");
    fixture.remote = makeRemote({
      deck: themed,
      externalThemes: [
        { package: {}, reference: otherReference, source: "{}" },
        { package: {}, reference: themeReference, source: "{}" },
      ],
      preparedThemes: [{
        reference: themeReference,
        descriptorHint: {
          validatorVersion: "theme-assets-2", descriptorDigest: "c".repeat(64), descriptorBytes: 10,
        },
      }],
    });
    fixture.catalog = {
      rows: [{ reference: themeReference, package: null, status: "pending", theme: null, error: null, authority: "remote" }],
      themes: [],
      error: null,
      retry: vi.fn(),
      pending: false,
    };
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(fixture.catalogInput).toMatchObject({
      enabled: true,
      authorityKey: "phone",
      legacy: [{ reference: themeReference }],
      hints: [{ reference: themeReference }],
    });
    expect(html).not.toContain("Installed theme unavailable");
    expect(html).not.toContain('data-kind="theme"');
  });

  it("shows a genuine catalog failure beside the trusted base", () => {
    const themeReference = { id: "midnight-maze", version: "0.1.0", digest: "a".repeat(64) };
    const themed = setCustomTheme(structuredClone(deck), themeReference, "dark");
    fixture.remote = makeRemote({ deck: themed });
    fixture.catalog = {
      rows: [{ reference: themeReference, package: null, status: "unavailable", theme: null,
        error: "This device is not authorized to load theme resources.", authority: "remote" }],
      themes: [],
      error: "This device is not authorized to load theme resources.",
      retry: vi.fn(),
      pending: false,
    };
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain("Installed theme unavailable");
    expect(html).toContain("This device is not authorized to load theme resources.");
    expect(html).toContain("Retry theme resources");
    expect(html).not.toContain('disabled=""');

    fixture.catalog.pending = true;
    expect(renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null })))
      .toContain('disabled=""');
  });

  it("does not offer a catalog retry for a server-side theme failure", () => {
    fixture.remote = makeRemote({ themeError: "This deck uses a theme that is not available here." });
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain("This deck uses a theme that is not available here.");
    expect(html).not.toContain("Retry theme resources");
  });

  it("offers a local-only disconnect while connecting and while loaded but disconnected", () => {
    fixture.remote = makeRemote({ phase: "connecting", deck: null, statusText: "Disconnected. Reconnecting…" });
    const connecting = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(connecting).toContain("Disconnect this phone");
    expect(connecting).toContain("The desktop keeps its approval until you revoke it there.");

    fixture.remote = makeRemote({ phase: "disconnected" });
    const disconnected = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(disconnected).toContain("Controls are disabled until the desktop connection returns.");
    expect(disconnected).toContain("Disconnect this phone");
  });

  it("shows the honest signed-out screen with fresh pairing and visible storage failure", () => {
    fixture.remote = makeRemote({
      phase: "signedout", deck: null,
      warning: "Check the desktop before trying again.",
      statusText: "Disconnected on this phone. This browser could not remember that choice, so it may reconnect after you reopen the app.",
    });
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain("<h1>Disconnected on this phone</h1>");
    expect(html).toContain("Automatic reconnect is paused on this phone.");
    expect(html).toContain('role="alert">Check the desktop before trying again.');
    expect(html).toContain("may still list it until you revoke it in Settings → Phone connection");
    expect(html).toContain("Pairing link or code");
    expect(html).toContain("Request approval");
    expect(html).toContain("could not remember that choice");
    expect(html).not.toContain("Connect your phone");
  });

  it("hides the catalog retry while inactive", () => {
    const themeReference = { id: "midnight-maze", version: "0.1.0", digest: "a".repeat(64) };
    const themed = setCustomTheme(structuredClone(deck), themeReference, "dark");
    fixture.remote = makeRemote({ deck: themed, phase: "disconnected" });
    fixture.catalog = {
      rows: [], themes: [], error: "The theme resources could not be loaded.",
      retry: vi.fn(), pending: false,
    };
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).not.toContain("Retry theme resources");
  });

  it("offers a manual phone-interface check on Settings without desktop-updater wording", () => {
    fixture.remote = makeRemote();
    fixture.showSettings = true;
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain("App updates");
    expect(html).toContain("Check for updates");
    expect(html).toContain("Updates the phone interface from this desktop. It does not update the desktop app.");
    expect(html).not.toContain("desktop updater");
    expect(html).toMatch(/<h2 id="phone-updates-heading" class="settings-heading">App updates<span class="setting-help">/);
    expect(html).toContain('role="tooltip"');
  });

  it("keeps a ready update visible with an explicit Reload on Settings", () => {
    fixture.remote = makeRemote();
    fixture.showSettings = true;
    fixture.updateCheck = { status: "ready" };
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain("A new phone interface is ready.");
    expect(html).toContain("Check for updates");
    expect(buttonFor(html, "Reload")).toContain("Reload");
    expect(buttonFor(html, "Reload")).not.toContain('disabled=""');
  });

  it("blocks Reload while a control action is still in flight", () => {
    fixture.remote = makeRemote({ busyControlId: "ctl_volume" });
    fixture.showSettings = true;
    fixture.updateCheck = { status: "ready" };
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain("Finish the control action before reloading.");
    expect(buttonFor(html, "Reload")).toContain('disabled=""');
  });

  it("blocks Reload rather than discarding an unresolved action warning", () => {
    fixture.remote = makeRemote({ warning: "Unknown — check the desktop before retrying." });
    fixture.showSettings = true;
    fixture.updateCheck = { status: "ready" };
    const html = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(html).toContain("An unresolved action result would be lost. Check the desktop first.");
    expect(buttonFor(html, "Reload")).toContain('disabled=""');
  });

  it("keeps current and failed check results visible on Settings", () => {
    fixture.remote = makeRemote();
    fixture.showSettings = true;
    fixture.updateCheck = { status: "current" };
    expect(renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null })))
      .toContain("Up to date with this desktop.");

    fixture.updateCheck = { status: "failed", message: "Could not check for updates." };
    const failed = renderToStaticMarkup(createElement(RemotePhoneApp, { initialInvite: null }));
    expect(failed).toContain('role="alert">Could not check for updates.');
    expect(failed).toContain("Check for updates");
  });
});

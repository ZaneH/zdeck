import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import subway from "../themes/subway.json";
import { validateThemePackage } from "../lib/themePackage";
import { activeThemeSettings, referenceKey, resolveDeckTheme } from "../lib/customThemes";
import { createDefaultDeck, setCustomTheme } from "../lib/deck";
import { useThemePreferences } from "../lib/useThemePreferences";
import { THEME_SETTINGS_KEY, type ThemePreferences } from "../lib/themeSettings";
import { VALIDATOR_VERSION } from "../lib/themeAssetDescriptor";
import { presentationProfiles } from "../lib/themePresentation";
import type { PreparedRuntimeTheme } from "../lib/runtimeThemes";
import { ThemeSettingsCard } from "./ThemeSettingsCard";
import { PhoneDeck } from "./PhoneDeck";
import { StyledControlSurface } from "./StyledControlSurface";

const pkg = validateThemePackage({ ...subway, id: "vendor-theme", name: "Vendor theme", appearance: { ...subway.appearance, base: "dark", tileRadius: 8 }, settings: [...subway.settings, {
  id: "square", label: "Square tiles", default: "off", options: [{ id: "off", label: "Off", appearance: {} }, { id: "on", label: "On", appearance: { tileRadius: 0 } }],
}] })!;
const reference = { id: pkg.id, version: pkg.version, digest: "a".repeat(64) };
const installed: PreparedRuntimeTheme = {
  kind: "prepared", package: pkg, reference,
  descriptor: { schema: 1, reference, validatorVersion: VALIDATOR_VERSION, package: pkg, presentation: presentationProfiles.dark,
    css: ".setting-probe { background: var(--bg); color: var(--text); border-radius: var(--tile-radius); padding: 20px; }", urls: [], assets: [], licenseText: "MIT" },
  load: async () => new Uint8Array(),
};
const themes = [installed];
const deck = setCustomTheme(createDefaultDeck(), reference, "dark");
deck.pages[0].sections.push({ ...deck.pages[0].sections[0], id: "builtin-section", name: "Built-in", theme: "subway", controls: [] });

function Fixture() {
  const [app, setApp] = useState<"light" | "dark">("dark");
  const preferences = useThemePreferences(false, app);
  const theme = resolveDeckTheme(deck, themes, preferences.value);
  return <div style={{ padding: 20, maxWidth: 800 }}>
    <button type="button" className="button secondary" onClick={() => setApp(app === "dark" ? "light" : "dark")}>App appearance: {app}</button>
    <ThemeSettingsCard groups={activeThemeSettings(deck, themes)} preferences={preferences.value} onChange={preferences.change} error={preferences.error} onRetry={preferences.retry} />
    <div data-testid="resolved" style={theme.style}>
      <StyledControlSurface theme={theme} title="Configured isolated controls" accent={deck.accent}><div className="setting-probe">Configured controls</div></StyledControlSurface>
    </div>
    <PhoneDeck initialDeck={deck} initialStatus="loaded" mode="native" installedThemes={themes} themeSettings={preferences.value} />
  </div>;
}
function NativePreferencesFixture() {
  const preferences = useThemePreferences(true, "dark");
  const theme = resolveDeckTheme(deck, themes, preferences.value);
  return <>
    <ThemeSettingsCard groups={activeThemeSettings(deck, themes)} preferences={preferences.value}
      onChange={preferences.change} disabled={!preferences.ready} error={preferences.error} onRetry={preferences.retry} />
    <div data-testid="native-resolved" style={theme.style} />
  </>;
}
function NativeFixture() {
  const [instance, setInstance] = useState(0);
  return <div style={{ padding: 20 }}><button type="button" onClick={() => setInstance(value => value + 1)}>Restart editor</button><NativePreferencesFixture key={instance} /></div>;
}
let nativeValue: ThemePreferences;
let nativeWrites = 0;
let nativeRestored = false;
let failWrite = false;
let failRead = false;
let recoveryWarning: string | null = null;
let failBrowserRead = false;

const meta = { title: "Settings/Theme declarations", component: Fixture, parameters: { layout: "fullscreen" }, beforeEach: () => {
  window.localStorage.removeItem(THEME_SETTINGS_KEY);
  window.localStorage.removeItem("app.subwayAppearance.v1");
} } satisfies Meta<typeof Fixture>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NativePreferenceRestoration: Story = {
  render: () => <NativeFixture />,
  beforeEach: () => {
    nativeValue = { values: { [referenceKey(reference)]: { appearance: "dark" }, "builtin:subway": { appearance: "dark", contrast: "high" } }, appAppearance: "dark" };
    nativeWrites = 0; nativeRestored = false; failWrite = false; failRead = false; recoveryWarning = null;
    localStorage.setItem("app.subwayAppearance.v1", '"match"');
    const target = window as unknown as { __TAURI_INTERNALS__?: { invoke: (command: string, args?: { value: ThemePreferences }) => Promise<unknown> } };
    const previous = target.__TAURI_INTERNALS__;
    target.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      if (command === "theme_get_settings") {
        if (failRead) throw new Error("fixture read failure");
        return { value: structuredClone(nativeValue), error: recoveryWarning, restored: nativeRestored };
      }
      if (command === "theme_set_settings") {
        nativeWrites++;
        if (failWrite) throw new Error("fixture write failure");
        nativeValue = structuredClone(args!.value);
        nativeRestored = true;
        recoveryWarning = null;
        return null;
      }
      throw new Error("Unexpected IPC");
    } };
    return () => { if (previous) target.__TAURI_INTERNALS__ = previous; else delete target.__TAURI_INTERNALS__; };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const vendor = () => within(canvasElement.querySelectorAll<HTMLElement>(".theme-settings-group")[0]);
    await waitFor(() => expect(nativeWrites).toBeGreaterThan(0));
    expect(nativeValue.values["builtin:subway"]).toEqual({ appearance: "match", contrast: "high" });
    expect(nativeValue.values[referenceKey(reference)].appearance).toBe("dark");
    localStorage.removeItem(THEME_SETTINGS_KEY);
    localStorage.removeItem("app.subwayAppearance.v1");
    await userEvent.click(canvas.getByRole("button", { name: "Restart editor" }));
    await waitFor(() => expect(vendor().getByRole("button", { name: "Appearance: Dark" })).not.toBeDisabled());
    const choose = async (option: string) => {
      await userEvent.click(vendor().getByRole("button", { name: /^Appearance:/ }));
      await userEvent.click(vendor().getByRole("menuitemradio", { name: option }));
    };
    failWrite = true;
    await choose("Light");
    await waitFor(() => expect(canvas.getByRole("alert").textContent).toContain("could not be synchronized or saved"));
    expect(canvas.getByTestId("native-resolved").style.colorScheme).toBe("light");
    expect(nativeValue.values[referenceKey(reference)].appearance).toBe("dark");
    failWrite = false;
    await userEvent.click(canvas.getByRole("button", { name: "Retry theme settings" }));
    await waitFor(() => expect(nativeValue.values[referenceKey(reference)].appearance).toBe("light"));
    // A stale browser copy after a browser-storage failure must not erase a native saved choice.
    localStorage.setItem(THEME_SETTINGS_KEY, JSON.stringify({ values: { [referenceKey(reference)]: { appearance: "dark" } }, appAppearance: "dark" }));
    await userEvent.click(canvas.getByRole("button", { name: "Restart editor" }));
    await waitFor(() => expect(vendor().getByRole("button", { name: "Appearance: Light" })).not.toBeDisabled());
    const writes = nativeWrites;
    failRead = true;
    await userEvent.click(canvas.getByRole("button", { name: "Restart editor" }));
    await waitFor(() => expect(canvas.getByRole("alert").textContent).toContain("could not be read"));
    expect(vendor().getByRole("button", { name: "Appearance: Light" })).toBeDisabled();
    expect(nativeWrites).toBe(writes);
    failRead = false;
    await userEvent.click(canvas.getByRole("button", { name: "Retry theme settings" }));
    await waitFor(() => expect(vendor().getByRole("button", { name: "Appearance: Light" })).not.toBeDisabled());
    await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
    recoveryWarning = "Saved theme settings could not be loaded. Reapply choices in Theme settings to save them.";
    failWrite = true;
    await userEvent.click(canvas.getByRole("button", { name: "Restart editor" }));
    await waitFor(() => expect(canvas.getByRole("alert").textContent).toContain("could not be synchronized or saved"));
    for (let i = 0; i < 2; i++) {
      const writes = nativeWrites;
      await userEvent.click(canvas.getByRole("button", { name: "Retry theme settings" }));
      await waitFor(() => expect(nativeWrites).toBeGreaterThan(writes));
      await waitFor(() => expect(canvas.getByRole("alert").textContent).toContain("could not be synchronized or saved"));
      expect(canvas.getByRole("alert").textContent!.split("Saved theme settings could not be loaded").length - 1).toBeLessThanOrEqual(1);
    }
    failWrite = false;
    await userEvent.click(canvas.getByRole("button", { name: "Retry theme settings" }));
    await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
    expect(recoveryWarning).toBeNull();
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === THEME_SETTINGS_KEY) throw Error("fixture editor storage failure");
      return set.call(this, key, value);
    };
    try {
      await choose("Dark");
      await waitFor(() => expect(nativeValue.values[referenceKey(reference)].appearance).toBe("dark"));
      expect(canvas.getByRole("alert").textContent).toContain("were not saved");
      const writes = nativeWrites;
      await userEvent.click(canvas.getByRole("button", { name: "Retry theme settings" }));
      await waitFor(() => expect(nativeWrites).toBeGreaterThan(writes));
      expect(canvas.getByRole("alert").textContent).toContain("were not saved in editor storage");
    } finally { Storage.prototype.setItem = set; }
    await userEvent.click(canvas.getByRole("button", { name: "Retry theme settings" }));
    await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
  },
};

export const BrowserReadRetry: Story = {
  render: () => {
    const [instance, setInstance] = useState(0);
    return <><button type="button" onClick={() => setInstance(value => value + 1)}>Restart editor</button><Fixture key={instance} /></>;
  },
  beforeEach: () => {
    localStorage.setItem(THEME_SETTINGS_KEY, JSON.stringify({ values: { [referenceKey(reference)]: { appearance: "dark" } }, appAppearance: "dark" }));
    failBrowserRead = true;
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === THEME_SETTINGS_KEY && failBrowserRead) throw Error("fixture read failure");
      return get.call(this, key);
    };
    return () => { Storage.prototype.getItem = get; failBrowserRead = false; };
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const vendor = () => within(canvasElement.querySelectorAll<HTMLElement>(".theme-settings-group")[0]);
    expect(canvas.getByRole("alert").textContent).toContain("could not be loaded");
    expect(vendor().getByRole("button", { name: /^Appearance:/ })).not.toBeDisabled();
    failBrowserRead = false;
    const saved = localStorage.getItem(THEME_SETTINGS_KEY);
    await userEvent.click(canvas.getByRole("button", { name: "Retry theme settings" }));
    await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
    expect(vendor().getByRole("button", { name: "Appearance: Dark" })).not.toBeDisabled();
    expect(localStorage.getItem(THEME_SETTINGS_KEY)).toBe(saved);
    await userEvent.click(canvas.getByRole("button", { name: "Restart editor" }));
    expect(vendor().getByRole("button", { name: "Appearance: Dark" })).not.toBeDisabled();
    localStorage.setItem(THEME_SETTINGS_KEY, "corrupt");
    await userEvent.click(canvas.getByRole("button", { name: "Restart editor" }));
    for (let i = 0; i < 2; i++) {
      await userEvent.click(canvas.getByRole("button", { name: "Retry theme settings" }));
      expect(localStorage.getItem(THEME_SETTINGS_KEY)).toBe("corrupt");
      expect(canvas.getByRole("alert").textContent!.split("could not be loaded").length - 1).toBe(1);
    }
    await userEvent.click(vendor().getByRole("button", { name: /^Appearance:/ }));
    await userEvent.click(vendor().getByRole("menuitemradio", { name: /^Dark$/ }));
    expect(canvas.queryByRole("alert")).toBeNull();
    expect(JSON.parse(localStorage.getItem(THEME_SETTINGS_KEY)!).values[referenceKey(reference)].appearance).toBe("dark");
  },
};

export const NarrowLongLabels: Story = {
  render: () => {
    const long = "A".repeat(80);
    const packageValue = validateThemePackage({ ...pkg, name: long, settings: [{ ...pkg.settings![0], label: long,
      options: pkg.settings![0].options.map(option => ({ ...option, label: long })) }] })!;
    return <div style={{ width: 320, maxWidth: "100%", padding: 16 }}><ThemeSettingsCard groups={[{ identity: referenceKey(reference), package: packageValue }]}
      preferences={{ values: {}, appAppearance: "dark" }} onChange={() => {}} /></div>;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const card = canvasElement.querySelector<HTMLElement>(".settings-card")!;
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    await userEvent.click(canvas.getByRole("button", { name: /^A{80}:/ }));
    expect(canvas.getAllByRole("menuitemradio").length).toBe(3);
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
  },
};

export const ThirdPartyParity: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const groups = canvasElement.querySelectorAll<HTMLElement>(".theme-settings-group");
    expect(groups.length).toBe(2);
    expect(groups[0].querySelector("h3")?.textContent).toBe("Vendor theme");
    expect(groups[1].querySelector("h3")?.textContent).toBe("Subway");
    const vendor = within(groups[0]);
    const choose = async (label: string, option: string) => {
      await userEvent.click(vendor.getByRole("button", { name: new RegExp(`^${label}:`) }));
      await userEvent.click(vendor.getByRole("menuitemradio", { name: option }));
    };
    await choose("Appearance", "Dark");
    await choose("Square tiles", "On");
    const resolved = canvas.getByTestId("resolved");
    await waitFor(() => {
      expect(resolved.style.getPropertyValue("--bg")).toBe("#000000");
      expect(resolved.style.colorScheme).toBe("dark");
      const frame = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Configured isolated controls"]')!;
      const probe = frame.contentDocument?.querySelector<HTMLElement>(".setting-probe");
      expect(probe).toBeTruthy();
      expect(frame.contentWindow!.getComputedStyle(probe!).backgroundColor).toBe("rgb(0, 0, 0)");
      expect(frame.contentWindow!.getComputedStyle(probe!).borderRadius).toBe("0px");
      expect(frame.contentWindow!.getComputedStyle(probe!).colorScheme).toBe("dark");
    });
    expect(canvasElement.querySelector<HTMLElement>(".phone-shell")?.style.colorScheme).toBe("dark");
    await choose("Appearance", "Match zDeck");
    await userEvent.click(canvas.getByRole("button", { name: "App appearance: dark" }));
    await waitFor(() => expect(resolved.style.colorScheme).toBe("light"));
    expect(JSON.parse(localStorage.getItem(THEME_SETTINGS_KEY)!).values[referenceKey(reference)]).toEqual({ appearance: "match", square: "on" });
    expect(canvasElement.ownerDocument.documentElement.style.getPropertyValue("--bg")).not.toBe("#000000");
  },
};

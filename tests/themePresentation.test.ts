import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ControlTile } from "../src/components/ControlTile";
import { Inspector } from "../src/components/Inspector";
import type { ComponentProps } from "react";
import {
  presentationProfiles, resolveGeometry, validateThemePresentation,
} from "../src/lib/themePresentation";
import { controlGeometry } from "../src/lib/theme";
import { MAX_COLUMN_SPAN, MAX_ROW_SPAN } from "../src/lib/deck";
import { THEMES } from "../src/lib/types";
import type { Control, Presentation, Theme } from "../src/lib/types";

const rule = (overrides: Record<string, unknown> = {}) => ({
  match: {}, defaultColumns: 1, defaultRows: 1, minColumns: 1, minRows: 1,
  maxColumns: 4, maxRows: 24, shape: "tile", ...overrides,
});
const profile = (rules: unknown[], sliderAxis: unknown = "horizontal") => ({ sliderAxis, rules });

// Independent expected behavior, including deliberate Glass module minima.
function legacyGeometry(control: Control, presentation: Presentation, theme: Theme) {
  const glass = theme === "glass";
  const module = glass && (control.action === "obs-scene" || presentation === "value");
  const wide = glass && (control.action === "media-play-pause" || presentation.startsWith("toggle-"));
  const verticalSlider = glass && presentation === "slider";
  const dial = glass && presentation === "dial";
  const columns = verticalSlider ? 1 : dial ? Math.max(2, control.columnSpan ?? 2)
    : control.columnSpan ?? (module || wide ? 2 : 1);
  const rows = verticalSlider || dial ? Math.max(2, control.rowSpan ?? 2) : control.rowSpan ?? (module ? 2 : 1);
  const shape = !glass ? "tile" : verticalSlider ? "slider" : dial ? "module"
    : columns === 1 && rows === 1 && presentation === "button" ? "circle"
    : columns > rows ? "capsule" : "module";
  return { columns, rows, shape };
}

describe("theme presentation validation", () => {
  it("accepts every built-in profile as a fresh validated value", () => {
    for (const theme of THEMES) {
      const valid = validateThemePresentation(presentationProfiles[theme]);
      expect(valid, theme).not.toBeNull();
      expect(valid).not.toBe(presentationProfiles[theme]);
      expect(valid!.rules).not.toBe(presentationProfiles[theme].rules);
    }
    expect(presentationProfiles.glass.sliderAxis).toBe("vertical");
    for (const theme of ["dark", "light", "terminal", "macintosh", "subway"] as const) {
      expect(presentationProfiles[theme].sliderAxis).toBe("horizontal");
    }
  });

  it("accepts optional minWidth without changing legacy serialization", () => {
    const legacy = profile([rule()]);
    expect(JSON.parse(JSON.stringify(validateThemePresentation(legacy)))).toEqual(legacy);
    for (const minWidth of [1, 134, 4096]) {
      expect(validateThemePresentation(profile([rule({ minWidth })]))?.rules[0].minWidth).toBe(minWidth);
    }
    for (const minWidth of [null, undefined, 0, -1, 1.5, 4097, Infinity, NaN, "134"]) {
      expect(validateThemePresentation(profile([rule({ minWidth })]))).toBeNull();
    }
  });

  it("requires ordered rules with a mandatory empty fallback", () => {
    expect(validateThemePresentation(profile([rule()]))).not.toBeNull();
    expect(validateThemePresentation(profile([]))).toBeNull();
    expect(validateThemePresentation(profile(Array.from({ length: 17 }, () => rule())))).toBeNull();
    expect(validateThemePresentation(profile([rule(), rule({ match: { action: "obs-scene" } })]))).toBeNull();
    expect(validateThemePresentation(profile([rule({ match: {} }), rule()]))).toBeNull();
    expect(validateThemePresentation(profile([rule({ match: { action: "obs-scene" } })]))).toBeNull();
  });

  it("rejects unknown, extra, malformed and out-of-range geometry", () => {
    for (const bad of [
      profile([rule()], "diagonal"),
      profile([rule()], null),
      { sliderAxis: "horizontal" },
      { sliderAxis: "horizontal", rules: [rule()], extra: true },
      profile([{ ...rule(), extra: true }]),
      profile([{ ...rule(), defaultRows: undefined }]),
      profile([rule({ match: { action: "Obs" } })]),
      profile([rule({ match: { action: "a".repeat(65) } })]),
      profile([rule({ match: { presentation: "knob" } })]),
      profile([rule({ match: { action: "obs-scene", scene: "x" } })]),
      profile([rule({ defaultColumns: 1.5 })]),
      profile([rule({ defaultColumns: 5 })]),
      profile([rule({ defaultRows: 25 })]),
      profile([rule({ maxColumns: 0 })]),
      profile([rule({ minRows: 0 })]),
      profile([rule({ minColumns: 3, defaultColumns: 2 })]),
      profile([rule({ defaultRows: 5, maxRows: 4 })]),
      profile([rule({ shape: "Auto" })]),
      profile([rule({ shape: "a".repeat(33) })]),
      profile([rule({ shape: 7 })]),
      profile([rule({ defaultColumns: Number.NaN })]),
      profile([rule({ defaultRows: Number.POSITIVE_INFINITY })]),
      profile([rule({ defaultRows: 2 ** 53 })]),
      null, [], "profile",
    ]) expect(validateThemePresentation(bad)).toBeNull();
  });

  it("reads only own keys, so inherited and prototype fields never count", () => {
    const inheritedMatch = Object.create({ action: "obs-scene" }) as Record<string, unknown>;
    expect(validateThemePresentation(profile([rule({ match: inheritedMatch }), rule()]))).toBeNull();
    const inheritedProfile = Object.assign(Object.create({ sliderAxis: "horizontal" }), { rules: [rule()] });
    expect(validateThemePresentation(inheritedProfile)).toBeNull();
    const polluted = JSON.parse('{"sliderAxis":"horizontal","rules":[{"match":{},"defaultColumns":1,"defaultRows":1,"minColumns":1,"minRows":1,"maxColumns":4,"maxRows":24,"shape":"tile"}],"__proto__":{"sliderAxis":"vertical"}}');
    expect(validateThemePresentation(polluted)).toBeNull();
  });

  it("clones rather than retaining caller objects", () => {
    const input = profile([rule({ shape: "auto" })]) as { rules: { defaultColumns: number }[] };
    const valid = validateThemePresentation(input)!;
    input.rules[0].defaultColumns = 4;
    expect(valid.rules[0].defaultColumns).toBe(1);
  });
});

describe("profile geometry resolution", () => {
  const play: Control = { id: "play", action: "media-play-pause", label: "Play" };

  it("sizes Auto from measured cells and gaps, preserving explicit spans and all theme minima", () => {
    const dial: Control = { id: "dial", action: "volume", label: "Volume", volume: 100 };
    const mac = presentationProfiles.macintosh;
    for (const [cellWidth, columnGap, expected] of [[134, 10, 1], [133, 10, 2], [62, 10, 2], [61, 10, 3], [10, 0, 4]]) {
      expect(resolveGeometry(mac, dial, "dial", { cellWidth, columnGap }).columns).toBe(expected);
      expect(resolveGeometry(mac, { ...dial, columnSpan: 2 }, "dial", { cellWidth, columnGap }).columns).toBe(2);
    }
    for (const theme of THEMES.filter(theme => theme !== "macintosh")) {
      expect(resolveGeometry(presentationProfiles[theme], dial, "dial", { cellWidth: 500, columnGap: 10 }).columns).toBe(theme === "glass" ? 2 : 1);
    }
    for (const cellWidth of [0, -1, NaN, Infinity]) {
      expect(resolveGeometry(mac, dial, "dial", { cellWidth, columnGap: 10 }).columns).toBe(1);
    }
    const custom = validateThemePresentation(profile([rule({ minWidth: 200, minColumns: 2, defaultColumns: 2 })]))!;
    expect(resolveGeometry(custom, dial, "dial", { cellWidth: 50, columnGap: 10 }).columns).toBe(4);
    expect(resolveGeometry(custom, dial, "dial", { cellWidth: 500, columnGap: 10 }).columns).toBe(2);
    expect(resolveGeometry(custom, dial, "dial").columns).toBe(2);
  });

  it("uses each horizontal theme's measured boundary only for Auto, not explicit spans", () => {
    const dial: Control = { id: "dial", action: "volume", label: "Volume", volume: 100 };
    for (const [theme, minimum] of [["dark", 130], ["light", 130], ["terminal", 130], ["macintosh", 134], ["subway", 148]] as const) {
      const profile = presentationProfiles[theme];
      for (const cellWidth of [minimum - 1, minimum, 500]) {
        expect(resolveGeometry(profile, dial, "dial", { cellWidth, columnGap: 8 }).columns).toBe(cellWidth < minimum ? 2 : 1);
        for (const columnSpan of [1, 2, 4]) {
          expect(resolveGeometry(profile, { ...dial, columnSpan }, "dial", { cellWidth, columnGap: 8 }).columns).toBe(columnSpan);
        }
      }
    }
  });

  it("lets the first matching rule win, including action and presentation together", () => {
    const custom = validateThemePresentation(profile([
      rule({ match: { action: "media-play-pause", presentation: "button" }, defaultColumns: 3, shape: "custom" }),
      rule({ match: { action: "media-play-pause" }, defaultColumns: 2, shape: "capsule" }),
      rule({ match: { presentation: "button" }, defaultColumns: 4, shape: "tile" }),
      rule(),
    ]))!;
    expect(resolveGeometry(custom, play, "button")).toEqual({ columns: 3, rows: 1, shape: "custom" });
    expect(resolveGeometry(custom, play, "slider")).toEqual({ columns: 2, rows: 1, shape: "capsule" });
    const other: Control = { id: "other", action: "mic-mute", label: "Mic" };
    expect(resolveGeometry(custom, other, "button"))
      .toEqual({ columns: 4, rows: 1, shape: "tile" });
    expect(resolveGeometry(custom, other, "dial"))
      .toEqual({ columns: 1, rows: 1, shape: "tile" });
  });

  it("honours a one-column dial rule without overriding its bounds", () => {
    const custom = validateThemePresentation(profile([rule({ maxColumns: 1 })]))!;
    const saved = { ...play, columnSpan: 1, rowSpan: 1 };
    expect(resolveGeometry(custom, saved, "dial")).toEqual({ columns: 1, rows: 1, shape: "tile" });
    expect(resolveGeometry(custom, saved, "button")).toEqual({ columns: 1, rows: 1, shape: "tile" });
    expect(saved.columnSpan).toBe(1);
  });

  it("prefers saved spans, then defaults, clamped to the rule bounds", () => {
    const custom = validateThemePresentation(profile([
      rule({ match: { presentation: "slider" }, defaultColumns: 2, defaultRows: 3, minColumns: 2, minRows: 2, maxColumns: 3, maxRows: 4, shape: "slider" }),
      rule(),
    ]))!;
    expect(resolveGeometry(custom, play, "slider")).toEqual({ columns: 2, rows: 3, shape: "slider" });
    expect(resolveGeometry(custom, { ...play, columnSpan: 1, rowSpan: 1 }, "slider"))
      .toEqual({ columns: 2, rows: 2, shape: "slider" });
    expect(resolveGeometry(custom, { ...play, columnSpan: 4, rowSpan: 9 }, "slider"))
      .toEqual({ columns: 3, rows: 4, shape: "slider" });
  });

  it("derives auto shapes generically and never mutates the control", () => {
    const custom = validateThemePresentation(profile([
      rule({ defaultColumns: 2, defaultRows: 2, maxColumns: 4, shape: "auto" }),
    ]))!;
    expect(resolveGeometry(custom, { ...play, columnSpan: 1, rowSpan: 1 }, "button").shape).toBe("circle");
    expect(resolveGeometry(custom, { ...play, columnSpan: 1, rowSpan: 1 }, "dial").shape).toBe("module");
    expect(resolveGeometry(custom, play, "button").shape).toBe("module");
    const wide = { ...play, columnSpan: 3, rowSpan: 1 };
    const saved = structuredClone(wide);
    expect(resolveGeometry(custom, wide, "button").shape).toBe("capsule");
    expect(wide).toEqual(saved);
  });

  it("allows one-column Macintosh dials by default and preserves saved widths", () => {
    const volume: Control = { id: "volume", action: "volume", label: "Volume", volume: 50, presentation: "dial" };
    for (const columnSpan of [undefined, 1, 2, MAX_COLUMN_SPAN]) {
      const control = { ...volume, columnSpan };
      expect(controlGeometry(control, "dial", "macintosh"))
        .toEqual({ columns: columnSpan ?? 1, rows: 1, shape: "tile" });
      expect(control.columnSpan).toBe(columnSpan);
    }
  });

  it("lets the inspector edit a saved one-column dial without forcing two", () => {
    const html = renderToStaticMarkup(createElement(Inspector, {
      control: { id: "volume", action: "volume", label: "Volume", volume: 50, presentation: "dial", columnSpan: 1 },
      pageName: "Home", previewVolume: 50, obs: { native: false }, system: { native: false }, plugin: { snapshots: {} },
      onPatch: () => {}, onRemove: () => {}, onPreviewPress: () => {}, onPreviewVolume: () => {},
    } as unknown as ComponentProps<typeof Inspector>));
    expect(html).toContain('aria-label="Width: 1"');
  });

  it("preserves explicit spans and deliberate Glass minima through the profiles", () => {
    const controls: Control[] = [play,
      { id: "scene", action: "obs-scene", label: "Scene", scene: "Main" },
      { id: "mute", action: "mic-mute", label: "Mute" },
      { id: "volume", action: "volume", label: "Volume", volume: 50 },
      { id: "plugin", action: "plugin", label: "Plugin", pluginId: "test", pluginAction: "level", pluginArgs: {} },
    ];
    for (const theme of THEMES.filter((theme) => theme !== "macintosh")) for (const original of controls) {
      for (const presentation of ["button", "slider", "dial", "toggle-switch", "toggle-button", "value"] as const) {
        for (const columnSpan of [undefined, 1, 2, MAX_COLUMN_SPAN]) {
          for (const rowSpan of [undefined, 1, 2, MAX_ROW_SPAN]) {
            const control = { ...original, columnSpan, rowSpan } as Control;
            const saved = structuredClone(control);
            expect(controlGeometry(control, presentation, theme)).toEqual(legacyGeometry(control, presentation, theme));
            expect(control).toEqual(saved);
          }
        }
      }
    }
    expect(controlGeometry({ ...play, columnSpan: 3, rowSpan: 2 }, "button", "light"))
      .toEqual({ columns: 3, rows: 2, shape: "tile" });
  });
});

describe("ControlTile presentation profile", () => {
  const control: Control = { id: "level", action: "volume", label: "Level", volume: 50, presentation: "slider" };

  it("honours a supplied vertical profile on a non-Glass appearance", () => {
    const vertical = validateThemePresentation(profile([
      rule({ match: { presentation: "slider" }, defaultColumns: 1, defaultRows: 2, minRows: 2, maxColumns: 1, shape: "slider" }),
      rule(),
    ], "vertical"))!;
    const html = renderToStaticMarkup(createElement(ControlTile, {
      control, variant: "phone", appearance: "dark", presentationProfile: vertical, volume: 50,
    }));
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain('--column-span:1;--row-span:2');
    expect(html).toContain('data-shape="slider"');
  });

  it("keeps the Dark appearance horizontal and 1×1 without saved spans", () => {
    const html = renderToStaticMarkup(createElement(ControlTile, {
      control, variant: "phone", appearance: "dark", volume: 50,
    }));
    expect(html).not.toContain('aria-orientation="vertical"');
    expect(html).not.toContain("--column-span");
    expect(html).toContain('data-shape="tile"');
  });
});

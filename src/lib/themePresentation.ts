import { PRESENTATIONS, type Control, type Presentation, type Theme } from "./types";

const validatedPresentation = Symbol("validatedThemePresentation");

/** Created by validation, including for built-ins; never cast raw package JSON to this type. */
export interface ThemePresentation {
  readonly [validatedPresentation]: true;
  readonly sliderAxis: "horizontal" | "vertical";
  readonly rules: readonly GeometryRule[];
}

export interface GeometryMatch {
  readonly action?: string;
  readonly presentation?: Presentation;
}

export interface GeometryRule {
  readonly match: GeometryMatch;
  readonly defaultColumns: number;
  readonly defaultRows: number;
  readonly minColumns: number;
  readonly minRows: number;
  readonly maxColumns: number;
  readonly maxRows: number;
  readonly shape: string;
  /** Minimum usable tile width in CSS pixels for Auto sizing. */
  readonly minWidth?: number;
}

export interface ResolvedGeometry {
  columns: number;
  rows: number;
  shape: string;
}

const IDENTIFIER = /^[a-z][a-z0-9-]{0,63}$/;
const SHAPE_IDENTIFIER = /^[a-z][a-z0-9-]{0,31}$/;
const PROFILE_KEYS = ["sliderAxis", "rules"] as const;
const RULE_KEYS = ["match", "defaultColumns", "defaultRows", "minColumns", "minRows", "maxColumns", "maxRows", "shape"] as const;
const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const exact = (x: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(x).length === keys.length && keys.every((key) => Object.hasOwn(x, key));
const integer = (x: unknown, min: number, max: number): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= min && x <= max;

/** Strict parsed-value validation; returns fresh plain objects or null. */
export function validateThemePresentation(value: unknown): ThemePresentation | null {
  if (!record(value) || !exact(value, PROFILE_KEYS)) return null;
  if (value.sliderAxis !== "horizontal" && value.sliderAxis !== "vertical") return null;
  const raw = value.rules;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 16) return null;
  const rules: GeometryRule[] = [];
  for (const [index, entry] of raw.entries()) {
    if (!record(entry) || !exact(entry, Object.hasOwn(entry, "minWidth") ? [...RULE_KEYS, "minWidth"] : RULE_KEYS)) return null;
    if (Object.hasOwn(entry, "minWidth") && !integer(entry.minWidth, 1, 4096)) return null;
    const match = validateMatch(entry.match, index === raw.length - 1);
    if (!match) return null;
    if (!integer(entry.defaultColumns, 1, 4) || !integer(entry.defaultRows, 1, 24)
      || !integer(entry.minColumns, 1, 4) || !integer(entry.minRows, 1, 24)
      || !integer(entry.maxColumns, 1, 4) || !integer(entry.maxRows, 1, 24)) return null;
    if (entry.minColumns > entry.defaultColumns || entry.defaultColumns > entry.maxColumns) return null;
    if (entry.minRows > entry.defaultRows || entry.defaultRows > entry.maxRows) return null;
    if (typeof entry.shape !== "string" || (entry.shape !== "auto" && !SHAPE_IDENTIFIER.test(entry.shape))) return null;
    rules.push({
      match,
      defaultColumns: entry.defaultColumns,
      defaultRows: entry.defaultRows,
      minColumns: entry.minColumns,
      minRows: entry.minRows,
      maxColumns: entry.maxColumns,
      maxRows: entry.maxRows,
      shape: entry.shape,
      ...(Object.hasOwn(entry, "minWidth") ? { minWidth: entry.minWidth as number } : {}),
    });
  }
  return { [validatedPresentation]: true, sliderAxis: value.sliderAxis, rules };
}

function validateMatch(value: unknown, fallback: boolean): GeometryMatch | null {
  if (!record(value) || !Object.keys(value).every((key) => key === "action" || key === "presentation")) return null;
  if (fallback) return Object.keys(value).length === 0 ? {} : null;
  const match: { action?: string; presentation?: Presentation } = {};
  if (Object.hasOwn(value, "action")) {
    if (typeof value.action !== "string" || !IDENTIFIER.test(value.action)) return null;
    match.action = value.action;
  }
  if (Object.hasOwn(value, "presentation")) {
    if (!PRESENTATIONS.includes(value.presentation as Presentation)) return null;
    match.presentation = value.presentation as Presentation;
  }
  return Object.keys(match).length > 0 ? match : null;
}

export interface GridMetrics {
  cellWidth: number;
  columnGap: number;
}

/** Saved spans win; Auto uses measured width when requested, otherwise the rule's default. */
export function resolveGeometry(
  profile: ThemePresentation,
  control: Pick<Control, "action" | "columnSpan" | "rowSpan">,
  presentation: Presentation,
  metrics?: GridMetrics,
): ResolvedGeometry {
  const rule = profile.rules.find(({ match }) =>
    (match.action === undefined || match.action === control.action)
    && (match.presentation === undefined || match.presentation === presentation))
    ?? profile.rules[profile.rules.length - 1];
  const autoColumns = rule.minWidth !== undefined && metrics
    && Number.isFinite(metrics.cellWidth) && metrics.cellWidth > 0
    && Number.isFinite(metrics.columnGap) && metrics.columnGap >= 0
    ? Math.ceil((rule.minWidth + metrics.columnGap) / (metrics.cellWidth + metrics.columnGap))
    : rule.defaultColumns;
  const columns = Math.min(rule.maxColumns, Math.max(rule.minColumns, control.columnSpan ?? autoColumns));
  const rows = Math.min(rule.maxRows, Math.max(rule.minRows, control.rowSpan ?? rule.defaultRows));
  const shape = rule.shape !== "auto" ? rule.shape
    : columns === 1 && rows === 1 && presentation === "button" ? "circle"
    : columns > rows ? "capsule" : "module";
  return { columns, rows, shape };
}

const macintosh = validateThemePresentation({
  sliderAxis: "horizontal",
  rules: [
    // Brave: 48px dial + 12px gap + 47.016px 100% readout + 24px padding + 2px border.
    { match: { presentation: "dial" }, defaultColumns: 1, defaultRows: 1, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "tile", minWidth: 134 },
    { match: {}, defaultColumns: 1, defaultRows: 1, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "tile" },
  ],
})!;

const classic = validateThemePresentation({
  sliderAxis: "horizontal",
  rules: [
    // Brave: 48px face + 12px gap + 43.828px 100% readout + 26px padding/border.
    { match: { presentation: "dial" }, defaultColumns: 1, defaultRows: 1, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "tile", minWidth: 130 },
    macintosh.rules[macintosh.rules.length - 1],
  ],
})!;

const subway = validateThemePresentation({
  sliderAxis: "horizontal",
  rules: [
    // 52px face + 20px gap + up to 53px system-font readout (Linux CI) + 26px padding/border.
    { match: { presentation: "dial" }, defaultColumns: 1, defaultRows: 1, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "tile", minWidth: 151 },
    { match: {}, defaultColumns: 1, defaultRows: 1, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "tile" },
  ],
})!;

const glass = validateThemePresentation({
  sliderAxis: "vertical",
  rules: [
    { match: { presentation: "slider" }, defaultColumns: 1, defaultRows: 2, minColumns: 1, minRows: 2, maxColumns: 1, maxRows: 24, shape: "slider" },
    { match: { presentation: "dial" }, defaultColumns: 2, defaultRows: 2, minColumns: 2, minRows: 2, maxColumns: 4, maxRows: 24, shape: "module" },
    { match: { action: "obs-scene" }, defaultColumns: 2, defaultRows: 2, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "auto" },
    { match: { presentation: "value" }, defaultColumns: 2, defaultRows: 2, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "auto" },
    { match: { action: "media-play-pause" }, defaultColumns: 2, defaultRows: 1, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "auto" },
    { match: { presentation: "toggle-switch" }, defaultColumns: 2, defaultRows: 1, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "auto" },
    { match: { presentation: "toggle-button" }, defaultColumns: 2, defaultRows: 1, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "auto" },
    { match: {}, defaultColumns: 1, defaultRows: 1, minColumns: 1, minRows: 1, maxColumns: 4, maxRows: 24, shape: "auto" },
  ],
})!;

/** Built-in profiles are keyed by theme; the resolver itself never branches on a theme name. */
export const presentationProfiles: Readonly<Record<Theme, ThemePresentation>> = {
  dark: classic,
  light: classic,
  glass,
  terminal: classic,
  macintosh,
  subway,
};

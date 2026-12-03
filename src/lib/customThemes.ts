import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  nativeThemeAvailable, listNativeThemes, pickNativeTheme, installNativeTheme, removeNativeTheme,
} from "./nativeTheme";
import { listNativeThemeSummary } from "./nativeThemeResources";
import type { NativeThemeCatalogSummary } from "./nativeThemeResources";
import type { InstalledTheme } from "./nativeTheme";
export type { InstalledTheme } from "./nativeTheme";
import type { Deck, Section, Theme } from "./types";
import { sectionAppearance } from "./sections";
import { builtinThemePackages, terminalStyleTheme } from "./builtinStyleThemes";
import {
  THEME_COLOR_KEYS,
  resolveThemeSettings,
  validateCustomThemeReference,
  validateThemePackage,
} from "./themePackage";
import type {
  CustomThemeReference,
  ThemePackage,
  ThemePackageAppearance,
  ThemeColorKey,
  ThemeMotif,
} from "./themePackage";
import {
  hydrateNativeThemeCatalog,
  installedThemeRows,
  isPreparedRuntimeTheme,
  pendingNativeThemeCatalog,
} from "./runtimeThemes";
import type { RuntimeTheme, RuntimeThemeRow } from "./runtimeThemes";
import type { ThemeAssetLoader } from "./themeAssetResources";
import type { ValidatedThemeAssetDescriptor } from "./themeAssetDescriptor";
import type { ThemePresentation } from "./themePresentation";

export type { RuntimeTheme } from "./runtimeThemes";
import { DEFAULT_THEME_PREFERENCES, type ThemePreferences, type ThemeSettingsGroup } from "./themeSettings";

/** Injectable seam: App uses native IPC, Storybook uses a local fake. */
export interface ThemeAdapter {
  available(): boolean;
  list(): Promise<InstalledTheme[]>;
  /** Exact native catalog rows; adapters without it fall back to `list()`. */
  summary?(): Promise<NativeThemeCatalogSummary>;
  pick(): Promise<string | null>;
  install(source: string): Promise<InstalledTheme>;
  remove(reference: CustomThemeReference): Promise<void>;
}

export function nativeThemeAdapter(): ThemeAdapter {
  return {
    available: nativeThemeAvailable,
    list: listNativeThemes,
    summary: listNativeThemeSummary,
    pick: pickNativeTheme,
    install: installNativeTheme,
    remove: removeNativeTheme,
  };
}

/** Exact identity: same id, version and digest; a different digest never substitutes. */
export function referenceKey(reference: CustomThemeReference): string {
  return `${reference.id}@${reference.version}#${reference.digest}`;
}

export function findInstalledTheme(
  themes: readonly RuntimeTheme[],
  reference: CustomThemeReference | undefined,
): RuntimeTheme | null {
  const valid = reference ? validateCustomThemeReference(reference) : null;
  if (!valid) return null;
  const found = themes.find((theme) =>
    theme.reference.id === valid.id
    && theme.reference.version === valid.version
    && theme.reference.digest === valid.digest);
  if (!found) return null;
  const pkg = validateThemePackage(found.package);
  if (!pkg || pkg.id !== valid.id || pkg.version !== valid.version) return null;
  return { ...found, package: pkg };
}

const COLOR_TOKENS: Record<ThemeColorKey, string> = {
  bg: "--bg",
  bgSoft: "--bg-soft",
  surface: "--surface",
  surface2: "--surface-2",
  surface3: "--surface-3",
  border: "--border",
  borderStrong: "--border-strong",
  text: "--text",
  textMuted: "--text-muted",
  textFaint: "--text-faint",
  danger: "--danger",
  warning: "--warning",
  maze: "--maze",
  pellet: "--pellet",
  tileSurface: "--tile-surface",
};

/** Every package color and radius maps to a host token; no raw CSS value is accepted. */
export function appearanceTokens(appearance: ThemePackageAppearance): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const key of THEME_COLOR_KEYS) tokens[COLOR_TOKENS[key]] = appearance.colors[key];
  tokens["--section-bg"] = appearance.colors.bg;
  tokens["--tile-radius"] = `${appearance.tileRadius}px`;
  tokens["--section-radius"] = `${appearance.sectionRadius}px`;
  tokens["--phone-section-radius"] = `${appearance.sectionRadius}px`;
  tokens["--custom-motif-image"] = motifImage(appearance) ?? "none";
  return tokens;
}

export const CUSTOM_THEME_VARIABLES = [
  ...Object.values(COLOR_TOKENS),
  "--section-bg", "--tile-radius", "--section-radius", "--phone-section-radius",
  "--custom-motif-image",
];

const MAZE_SVG = (maze: string, pellet: string) =>
  `<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160' viewBox='0 0 160 160'>`
  + `<g fill='none' stroke='${maze}' stroke-opacity='.12' stroke-width='2'>`
  + `<path d='M0 24H56V56H104V0'/><path d='M0 88H40V120H96V88H160'/></g>`
  + `<g fill='${pellet}' fill-opacity='.25'><circle cx='20' cy='72' r='2'/><circle cx='76' cy='20' r='2'/></g></svg>`;

/** Host-owned sparse maze/pellet motif; only validated hex colors enter the data URL. */
function motifImage(appearance: ThemePackageAppearance): string | null {
  if (appearance.motif !== "maze") return null;
  const maze = appearance.colors.maze;
  const pellet = appearance.colors.pellet;
  return `url("data:image/svg+xml,${encodeURIComponent(MAZE_SVG(maze, pellet))}")`;
}

export function customThemeStyle(pkg: ThemePackage, values: Readonly<Record<string, string>> = {}, app: "light" | "dark" = "dark"): CSSProperties | null {
  const valid = validateThemePackage(pkg);
  if (!valid) return null;
  const resolved = resolveThemeSettings(valid, values, app);
  return { ...appearanceTokens(resolved.appearance), ...(resolved.colorScheme ? {
    colorScheme: resolved.colorScheme,
    // Scheme also selects readable small accent marks, for every package equally.
    "--control-accent-weight": resolved.colorScheme === "dark" ? "100%" : "50%",
  } : {}) } as CSSProperties;
}

/** Deck-area backdrop only: never paint behind trusted editor chrome or expose its palette. */
export function customBackdropStyle(custom: RuntimeTheme | null, preferences: ThemePreferences = DEFAULT_THEME_PREFERENCES): CSSProperties | null {
  if (!custom) return null;
  const tokens = settingsStyle(custom.package, referenceKey(custom.reference), preferences) as Record<string, string>;
  return {
    backgroundColor: tokens["--bg"],
    "--custom-motif-image": tokens["--custom-motif-image"],
  } as CSSProperties;
}

/** Prepared surface resources stay owned by PreparedThemeSurface, not the host document. */
export interface PreparedThemeSurfaceSpec {
  descriptor: ValidatedThemeAssetDescriptor;
  load: ThemeAssetLoader;
  presentation: ThemePresentation;
}

export type ResolvedThemeSurface = NonNullable<InstalledTheme["style"]> | PreparedThemeSurfaceSpec;

export interface ResolvedTheme {
  /** Built-in base that keeps control geometry and focus behavior. */
  appearance: Theme;
  custom: RuntimeTheme | null;
  /** A reference exists but no exact installed package was found. */
  missing: boolean;
  style: CSSProperties;
  motif: ThemeMotif | null;
  /** Full CSS stays inside an isolated document; never apply it to the host. */
  surface?: ResolvedThemeSurface;
}

const BUILTIN_STYLE = {} as CSSProperties;

function settingsStyle(pkg: ThemePackage, identity: string, preferences: ThemePreferences): CSSProperties {
  return customThemeStyle(pkg, preferences.values[identity], preferences.appAppearance) ?? BUILTIN_STYLE;
}

function resolvedBuiltin(appearance: Theme, preferences: ThemePreferences): ResolvedTheme {
  if (appearance === "terminal" && terminalStyleTheme?.style) {
    return { ...resolvedCustom(terminalStyleTheme, preferences), custom: null };
  }
  const pkg = builtinThemePackages[appearance];
  return { appearance, custom: null, missing: appearance === "terminal", style: pkg ? settingsStyle(pkg, `builtin:${appearance}`, preferences) : BUILTIN_STYLE, motif: null };
}

function resolvedCustom(custom: RuntimeTheme, preferences: ThemePreferences): ResolvedTheme {
  if (isPreparedRuntimeTheme(custom)) {
    return {
      appearance: custom.package.appearance.base,
      custom,
      missing: false,
      style: settingsStyle(custom.package, referenceKey(custom.reference), preferences),
      motif: custom.package.appearance.motif,
      surface: {
        descriptor: custom.descriptor,
        load: custom.load,
        presentation: custom.descriptor.presentation,
      },
    };
  }
  return {
    appearance: custom.package.appearance.base,
    custom,
    missing: false,
    style: settingsStyle(custom.package, referenceKey(custom.reference), preferences),
    motif: custom.package.appearance.motif,
    ...(custom.style ? { surface: custom.style } : {}),
  };
}

export function resolveDeckTheme(deck: Deck, themes: readonly RuntimeTheme[], preferences: ThemePreferences = DEFAULT_THEME_PREFERENCES): ResolvedTheme {
  if (!deck.customTheme) {
    return resolvedBuiltin(deck.theme, preferences);
  }
  const custom = findInstalledTheme(themes, deck.customTheme);
  return custom
    ? resolvedCustom(custom, preferences)
    : { appearance: deck.theme, custom: null, missing: true, style: BUILTIN_STYLE, motif: null };
}

export function resolveSectionTheme(
  deck: Deck,
  section: Section,
  themes: readonly RuntimeTheme[],
  preferences: ThemePreferences = DEFAULT_THEME_PREFERENCES,
): ResolvedTheme {
  const surface = sectionAppearance(deck, section);
  if (!surface.customTheme) {
    return resolvedBuiltin(surface.theme, preferences);
  }
  const custom = findInstalledTheme(themes, surface.customTheme);
  return custom
    ? resolvedCustom(custom, preferences)
    : { appearance: surface.theme, custom: null, missing: true, style: BUILTIN_STYLE, motif: null };
}

/** One settings group per exact theme used anywhere in the active deck. */
export function activeThemeSettings(deck: Deck, themes: readonly RuntimeTheme[]): ThemeSettingsGroup[] {
  const groups = new Map<string, ThemeSettingsGroup>();
  for (const surface of [deck, ...deck.pages.flatMap(page => page.sections.map(section => sectionAppearance(deck, section)))]) {
    const custom = surface.customTheme ? findInstalledTheme(themes, surface.customTheme) : null;
    const pkg = surface.customTheme ? custom?.package : builtinThemePackages[surface.theme];
    const identity = surface.customTheme ? referenceKey(surface.customTheme) : `builtin:${surface.theme}`;
    if (pkg?.settings?.length) groups.set(identity, { identity, package: pkg });
  }
  return [...groups.values()];
}

/** Exact references currently stored in this deck, including explicit section overrides. */
export function deckThemeReferences(deck: Deck): CustomThemeReference[] {
  const references = deck.customTheme ? [deck.customTheme] : [];
  for (const page of deck.pages) {
    for (const section of page.sections) if (section.customTheme) references.push(section.customTheme);
  }
  return references;
}

export function isThemeInUse(deck: Deck, reference: CustomThemeReference): boolean {
  const key = referenceKey(reference);
  return deckThemeReferences(deck).some((candidate) => referenceKey(candidate) === key);
}

/** Visible, concise recovery text. Never resolves a different digest or clears a reference. */
export function missingThemeWarning(
  deck: Deck,
  themes: readonly RuntimeTheme[],
  serverError?: string | null,
): string | null {
  const missing = deckThemeReferences(deck).find((reference) => !findInstalledTheme(themes, reference));
  if (!missing) return serverError ?? null;
  return `This deck uses the installed theme ${missing.id} ${missing.version}, which is not available here. Import the exact package or choose a built-in theme.`;
}

/** Native errors are short and sanitized; anything else gets a generic message. */
export function themeErrorMessage(value: unknown): string {
  const raw = typeof value === "string"
    ? value
    : value && typeof value === "object" && typeof (value as { message?: unknown }).message === "string"
      ? (value as { message: string }).message
      : "";
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "The theme operation failed.").slice(0, 300);
}

interface InstalledThemeState {
  adapter: ThemeAdapter | null;
  enabled: boolean;
  rows: RuntimeThemeRow[];
  loading: boolean;
  error: string | null;
}

const EMPTY_CATALOG: InstalledThemeState = {
  adapter: null, enabled: false, rows: [], loading: false, error: null,
};

const rowError = (rows: readonly RuntimeThemeRow[]): string | null =>
  rows.find((row) => row.status === "unavailable" && row.error)?.error ?? null;

/**
 * Loads the native catalog as exact rows plus the ready runtime themes they expose. The whole
 * snapshot is re-read on refresh so a removed theme cannot keep its cached desktop resources.
 * Rows are dropped immediately when the adapter changes or availability is lost, and a stale
 * completion from an older refresh never paints.
 *
 * A failed refresh keeps each row's metadata but drops ready rows to unavailable: an uncertain
 * index must not keep rendering a package the desktop may have already removed.
 */
export function useInstalledThemes(adapter: ThemeAdapter, enabled: boolean) {
  const [state, setState] = useState<InstalledThemeState>(EMPTY_CATALOG);
  const stateRef = useRef(state);
  const generation = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const commit = useCallback((next: InstalledThemeState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const refresh = useCallback(async () => {
    const generationAtStart = ++generation.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const previous = stateRef.current.enabled && stateRef.current.adapter === adapter
      ? stateRef.current.rows : [];
    if (!enabled || !adapter.available()) {
      commit({ adapter, enabled: false, rows: [], loading: false, error: null });
      return;
    }
    commit({ adapter, enabled: true, rows: previous, loading: true, error: null });
    const current = () => !controller.signal.aborted && generation.current === generationAtStart;
    try {
      let rows: RuntimeThemeRow[];
      if (adapter.summary) {
        const summary = await adapter.summary();
        if (!current()) return;
        commit({
          adapter, enabled: true, loading: true, error: null,
          rows: pendingNativeThemeCatalog(summary, previous),
        });
        rows = await hydrateNativeThemeCatalog(summary, controller.signal, previous);
      } else {
        rows = installedThemeRows(await adapter.list());
      }
      if (!current()) return;
      commit({ adapter, enabled: true, rows, loading: false, error: rowError(rows) });
    } catch (value) {
      if (!current()) return;
      const reason = themeErrorMessage(value);
      commit({
        adapter, enabled: true, loading: false, error: reason,
        rows: previous.map((row) => row.status === "ready"
          ? { ...row, status: "unavailable" as const, theme: null, error: reason }
          : row),
      });
    }
  }, [adapter, enabled, commit]);

  useEffect(() => {
    if (!enabled) {
      generation.current++;
      controllerRef.current?.abort();
      commit({ adapter, enabled: false, rows: [], loading: false, error: null });
      return;
    }
    void refresh();
    return () => { controllerRef.current?.abort(); };
  }, [adapter, enabled, refresh, commit]);

  // A changed adapter or lost availability must never paint the previous snapshot for a frame.
  const available = enabled && adapter.available();
  const active = available && state.enabled && state.adapter === adapter;
  const rows = active ? state.rows : [];
  return {
    rows,
    themes: rows.flatMap((row) => (row.status === "ready" && row.theme ? [row.theme] : [])),
    loading: available && (!active || state.loading),
    error: active ? state.error : null,
    refresh,
  };
}

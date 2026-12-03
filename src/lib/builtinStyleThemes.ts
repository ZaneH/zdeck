import subway from "../themes/subway.json";
import { TERMINAL_THEME_DIGEST, TERMINAL_THEME_SOURCE } from "../generated/terminalTheme";
import { parseThemeSource } from "./nativeTheme";
import type { InstalledTheme } from "./nativeTheme";
import { validateThemePackage, type ThemePackage } from "./themePackage";
import type { Theme } from "./types";

/** Built-in configurable themes use exactly the public package contract. */
export const builtinThemePackages: Partial<Record<Theme, ThemePackage>> = { subway: validateThemePackage(subway)! };

// The generated archive also passes the native importer in the cross-language fixture tests.
const terminal = parseThemeSource(TERMINAL_THEME_SOURCE);
export const terminalStyleTheme: InstalledTheme | null = terminal?.style ? {
  ...terminal,
  reference: { id: terminal.package.id, version: terminal.package.version, digest: TERMINAL_THEME_DIGEST },
} : null;

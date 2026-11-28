import { TERMINAL_THEME_DIGEST, TERMINAL_THEME_SOURCE } from "../generated/terminalTheme";
import { parseThemeSource } from "./nativeTheme";
import type { InstalledTheme } from "./nativeTheme";

// The generated archive also passes the native importer in the cross-language fixture tests.
const terminal = parseThemeSource(TERMINAL_THEME_SOURCE);
export const terminalStyleTheme: InstalledTheme | null = terminal?.style ? {
  ...terminal,
  reference: { id: terminal.package.id, version: terminal.package.version, digest: TERMINAL_THEME_DIGEST },
} : null;

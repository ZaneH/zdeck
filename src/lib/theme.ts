import type { Accent, Control, Presentation, Theme } from "./types";
import { CUSTOM_THEME_VARIABLES } from "./customThemes";
import { presentationProfiles, resolveGeometry } from "./themePresentation";

/** Profile-driven geometry; saved spans are honoured and never rewritten. */
export function controlGeometry(control: Control, presentation: Presentation, theme: Theme) {
  return resolveGeometry(presentationProfiles[theme], control, presentation);
}

/**
 * Applies only a trusted built-in base and the saved accent to the document.
 * Package tokens are scoped to their own surface; every call also clears legacy
 * root tokens so Settings, setup and install reviews never inherit package colors.
 */
export function applyTheme(theme: Theme, accent: Accent): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.setProperty("--accent", accent);
  for (const property of CUSTOM_THEME_VARIABLES) root.style.removeProperty?.(property);
  delete root.dataset.customTheme;
  delete root.dataset.customMotif;
  const themeColor = theme === "dark" ? "#18191b" : theme === "glass" ? "#15171b" : theme === "terminal" ? "#0b0f08" : theme === "macintosh" || theme === "subway" ? "#ffffff" : "#f4f5f6";
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", themeColor);
}

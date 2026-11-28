import type { ReactNode } from "react";
import appCss from "../styles.css?inline";
import { ACCENTS, type Accent } from "../lib/types";
import type { ResolvedTheme } from "../lib/customThemes";
import { IsolatedThemeSurface } from "./IsolatedThemeSurface";

/** The host keeps section actions outside; package CSS only sees host-rendered control slots. */
export function StyledControlSurface({ theme, title, accent, children }: {
  theme: ResolvedTheme; title: string; accent: Accent; children: ReactNode;
}) {
  if (!theme.surface) return <>{children}</>;
  const safeAccent = ACCENTS.some(item => item.value === accent) ? accent : ACCENTS[0].value;
  return <IsolatedThemeSurface title={title} stylesheets={[
    appCss,
    ":root { font-family: system-ui, sans-serif; }",
    theme.surface.css,
    `:root { --accent: ${safeAccent}; }`,
  ]}>
    <div className="phone-section" style={theme.style}>{children}</div>
  </IsolatedThemeSurface>;
}

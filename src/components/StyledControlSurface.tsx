import type { ReactNode } from "react";
import appCss from "../styles.css?inline";
import { ACCENTS, type Accent } from "../lib/types";
import type { ResolvedTheme } from "../lib/customThemes";
import { IsolatedThemeSurface } from "./IsolatedThemeSurface";
import { PreparedThemeSurface } from "./PreparedThemeSurface";

/** The host keeps section actions outside; package CSS only sees host-rendered control slots. */
export function StyledControlSurface({ theme, title, accent, children }: {
  theme: ResolvedTheme; title: string; accent: Accent; children: ReactNode;
}) {
  if (!theme.surface) return <>{children}</>;
  if ("descriptor" in theme.surface) {
    return <PreparedThemeSurface
      title={title}
      descriptor={theme.surface.descriptor}
      load={theme.surface.load}
      accent={accent}
      fallback={<div className="phone-section">{children}</div>}
    ><div className="phone-section" style={theme.style}>{children}</div></PreparedThemeSurface>;
  }
  const safeAccent = ACCENTS.some(item => item.value === accent) ? accent : ACCENTS[0].value;
  return <IsolatedThemeSurface title={title} stylesheets={[
    appCss,
    // Do not repeat the outer application's backdrop inside each control frame.
    ":root { font-family: system-ui, sans-serif; } body { background-image: none; }",
    theme.surface.css,
    `:root { --accent: ${safeAccent}; }`,
  ]}>
    <div className="phone-section" style={theme.style}>{children}</div>
  </IsolatedThemeSurface>;
}

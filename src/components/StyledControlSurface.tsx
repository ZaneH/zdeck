import type { ReactNode } from "react";
import appCss from "../styles.css?inline";
import { ACCENTS, type Accent } from "../lib/types";
import type { ResolvedTheme } from "../lib/customThemes";
import { IsolatedThemeSurface } from "./IsolatedThemeSurface";
import { PreparedThemeSurface } from "./PreparedThemeSurface";

/** The host keeps section actions outside; package CSS only sees host-rendered control slots. */
export function StyledControlSurface({ theme, title, accent, edgeToEdge, children }: {
  theme: ResolvedTheme; title: string; accent: Accent; edgeToEdge?: boolean; children: ReactNode;
}) {
  const sectionProps = { "data-appearance": theme.appearance, "data-phone-edge-to-edge": edgeToEdge ? "true" : undefined } as const;
  const contentStyle = { ...theme.style, color: "var(--text)", backgroundColor: "var(--bg)" };
  // Keep package tokens; the host edge-to-edge layout only overrides presentation it owns.
  const sectionStyle = edgeToEdge
    ? { ...theme.style, display: "flex", flexDirection: "column" as const, flex: "1 1 auto", minHeight: 0, padding: 0, border: 0, borderRadius: 0, boxShadow: "none", maxWidth: "none" }
    : theme.style;
  if (!theme.surface) return <>{children}</>;
  if ("descriptor" in theme.surface) {
    return <PreparedThemeSurface
      title={title}
      descriptor={theme.surface.descriptor}
      load={theme.surface.load}
      accent={accent}
      fill={edgeToEdge}
      contentStyle={contentStyle}
      fallback={<div className="phone-section" {...sectionProps} style={sectionStyle}>{children}</div>}
    ><div className="phone-section" {...sectionProps} style={sectionStyle}>{children}</div></PreparedThemeSurface>;
  }
  const safeAccent = ACCENTS.some(item => item.value === accent) ? accent : ACCENTS[0].value;
  return <IsolatedThemeSurface title={title} fill={edgeToEdge} contentStyle={contentStyle} stylesheets={[
    appCss,
    // Do not repeat the outer application's backdrop inside each control frame.
    ":root { font-family: system-ui, sans-serif; } body { background-image: none; }",
    theme.surface.css,
    `:root { --accent: ${safeAccent}; }`,
  ]}>
    <div className="phone-section" {...sectionProps} style={sectionStyle}>{children}</div>
  </IsolatedThemeSurface>;
}

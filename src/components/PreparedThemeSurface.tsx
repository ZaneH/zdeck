import { useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import appCss from "../styles.css?inline";
import { ACCENTS, type Accent } from "../lib/types";
import type { ValidatedThemeAssetDescriptor } from "../lib/themeAssetDescriptor";
import { prepareThemeResources } from "../lib/themeAssetResources";
import type { PreparedThemeResources, ThemeAssetLoader } from "../lib/themeAssetResources";
import { IsolatedThemeSurface } from "./IsolatedThemeSurface";

/**
 * Renders host children inside IsolatedThemeSurface after the caller's loader supplies every
 * descriptor asset. The component owns the prepared Blob URLs and revokes them on change/unmount.
 * While pending or after a failure, trusted host children (or the caller's `fallback`) render in a
 * plain host container without package CSS, stylesheets or fonts.
 */
export function PreparedThemeSurface({ title, descriptor, load, accent, fallback, children, className, style, fill, contentStyle }: {
  title: string;
  descriptor: ValidatedThemeAssetDescriptor;
  load: ThemeAssetLoader;
  /** Narrow accent allowlist only; arbitrary stylesheet input stays unsupported. */
  accent?: Accent;
  fallback?: ReactNode;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  contentStyle?: CSSProperties;
  fill?: boolean;
}) {
  // The caller memoizes its loader; changing its authority must restart the resource owner.
  const [state, setState] = useState<{
    descriptor: ValidatedThemeAssetDescriptor;
    load: ThemeAssetLoader;
    resources: PreparedThemeResources | null;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let prepared: PreparedThemeResources | null = null;
    setState(null);
    prepareThemeResources(descriptor, load, controller.signal)
      .then((result) => {
        if (!active) { result.dispose(); return; }
        prepared = result;
        setState({ descriptor, load, resources: result });
      }, () => { if (active) setState({ descriptor, load, resources: null }); });
    return () => {
      active = false;
      controller.abort();
      prepared?.dispose();
    };
  }, [descriptor, load]);

  // Never paint previous-package resources during the render before effect cleanup.
  const trusted = fallback ?? children;
  if (!state || state.descriptor !== descriptor || state.load !== load) {
    return <div className={className} style={style}>{trusted}</div>;
  }
  // Null resources after a settled descriptor/loader pair is a failed preparation.
  const resources = state.resources;
  if (!resources) {
    return <>
      <p role="alert">Theme assets could not be loaded. Using the base appearance.</p>
      <div className={className} style={style}>{trusted}</div>
    </>;
  }
  const safeAccent = accent && ACCENTS.some(item => item.value === accent) ? accent : undefined;
  return <IsolatedThemeSurface
    title={title}
    fill={fill}
    contentStyle={contentStyle}
    stylesheets={[
      appCss,
      // App backdrops belong to the outer shell; package CSS may supply its own frame backdrop.
      ":root { font-family: system-ui, sans-serif; } body { background-image: none; }",
      resources.css,
      ...(safeAccent ? [`:root { --accent: ${safeAccent}; }`] : []),
    ]}
    className={className}
    style={style}
  >{children}</IsolatedThemeSurface>;
}

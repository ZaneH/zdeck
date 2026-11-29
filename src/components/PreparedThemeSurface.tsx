import { useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import appCss from "../styles.css?inline";
import type { ValidatedThemeAssetDescriptor } from "../lib/themeAssetDescriptor";
import { prepareThemeResources } from "../lib/themeAssetResources";
import type { PreparedThemeResources, ThemeAssetLoader } from "../lib/themeAssetResources";
import { IsolatedThemeSurface } from "./IsolatedThemeSurface";

/**
 * Renders host children inside IsolatedThemeSurface after the caller's loader supplies every
 * descriptor asset. The component owns the prepared Blob URLs and revokes them on change/unmount.
 */
export function PreparedThemeSurface({ title, descriptor, load, children, className, style }: {
  title: string;
  descriptor: ValidatedThemeAssetDescriptor;
  load: ThemeAssetLoader;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  // The caller memoizes its loader; changing its authority must restart the resource owner.
  const [state, setState] = useState<{
    descriptor: ValidatedThemeAssetDescriptor;
    load: ThemeAssetLoader;
    resources: PreparedThemeResources | null;
    failed: boolean;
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
        setState({ descriptor, load, resources: result, failed: false });
      }, () => { if (active) setState({ descriptor, load, resources: null, failed: true }); });
    return () => {
      active = false;
      controller.abort();
      prepared?.dispose();
    };
  }, [descriptor, load]);

  // Never paint previous-package resources during the render before effect cleanup.
  if (!state || state.descriptor !== descriptor || state.load !== load) return null;
  if (state.failed) return <p role="alert">Theme assets could not be prepared.</p>;
  const resources = state.resources;
  if (!resources) return null;
  return <IsolatedThemeSurface
    title={title}
    stylesheets={[appCss, ":root { font-family: system-ui, sans-serif; }", resources.css]}
    className={className}
    style={style}
  >{children}</IsolatedThemeSurface>;
}

import { useEffect, useRef, useState } from "react";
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
  // A fresh inline loader must not restart preparation on every render.
  const loadRef = useRef(load);
  loadRef.current = load;
  const [resources, setResources] = useState<PreparedThemeResources | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let prepared: PreparedThemeResources | null = null;
    setResources(null);
    setFailed(false);
    prepareThemeResources(descriptor, (asset, signal) => loadRef.current(asset, signal), controller.signal)
      .then((result) => {
        if (!active) { result.dispose(); return; }
        prepared = result;
        setResources(result);
      }, () => { if (active) setFailed(true); });
    return () => {
      active = false;
      controller.abort();
      prepared?.dispose();
    };
  }, [descriptor]);

  if (failed) return <p role="alert">Theme assets could not be prepared.</p>;
  if (!resources) return null;
  return <IsolatedThemeSurface
    title={title}
    stylesheets={[appCss, ":root { font-family: system-ui, sans-serif; }", resources.css]}
    className={className}
    style={style}
  >{children}</IsolatedThemeSurface>;
}

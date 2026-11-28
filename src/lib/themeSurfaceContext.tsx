import { createContext, useContext } from "react";

/** True for host React children rendered inside IsolatedThemeSurface's blob-only frame. */
const InsideIsolatedThemeSurface = createContext(false);

export const IsolatedThemeSurfaceProvider = InsideIsolatedThemeSurface.Provider;

export function useInsideIsolatedThemeSurface() {
  return useContext(InsideIsolatedThemeSurface);
}

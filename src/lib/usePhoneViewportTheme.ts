import { useEffect } from "react";
import type { RefObject } from "react";
import type { ResolvedTheme } from "./customThemes";

/** Match installed-app safe areas to the active phone surface, without leaking package tokens. */
export function usePhoneViewportTheme(scrollerRef: RefObject<HTMLElement | null>, theme: ResolvedTheme | null) {
  useEffect(() => {
    const shell = scrollerRef.current?.parentElement;
    if (!shell || !theme) return;
    const color = getComputedStyle(shell).backgroundColor;
    const root = document.documentElement;
    const body = document.body;
    const meta = document.querySelector('meta[name="theme-color"]');
    const previous = { root: root.style.backgroundColor, body: body.style.backgroundColor, meta: meta?.getAttribute("content") };
    root.style.backgroundColor = color;
    body.style.backgroundColor = color;
    meta?.setAttribute("content", color);
    return () => {
      root.style.backgroundColor = previous.root;
      body.style.backgroundColor = previous.body;
      if (previous.meta != null) meta?.setAttribute("content", previous.meta);
      else meta?.removeAttribute("content");
    };
  }, [scrollerRef, theme]);
}

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import { IsolatedThemeSurfaceProvider } from "../lib/themeSurfaceContext";
import { forwardThemeSurfaceKey, forwardThemeSurfaceTouchMove } from "../lib/themeSurfaceEvents";

// Oversized surfaces scroll inside the frame instead of growing the host layout without bound.
const MAX_HEIGHT = 16_384;
const FRAME_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src blob:; font-src blob:; " +
  "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
// Static document: no caller, theme or package text is concatenated into this HTML.
const FRAME_DOCUMENT = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><style>html,body{margin:0;padding:0}body{display:flow-root}</style></head><body></body></html>`;

/**
 * Renders trusted host children into a same-origin sandboxed frame. WebKit requires
 * allow-scripts for host callbacks; CSP forbids document scripts and package code.
 * Stylesheets are prepared by the caller (validated CSS text, already-resolved blob URLs);
 * the component only inserts them as text and owns the frame's height.
 */
export function IsolatedThemeSurface({ title, stylesheets, children, className, style, fill, contentStyle }: {
  title: string;
  stylesheets: readonly string[];
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Host-resolved tokens and scheme; never package CSS text. */
  contentStyle?: CSSProperties;
  fill?: boolean;
}) {
  const [doc, setDoc] = useState<Document | null>(null);
  const [wrapper, setWrapper] = useState<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(0);
  const [sizeLimited, setSizeLimited] = useState(false);
  // Slider callbacks often recreate the array, but must not reload identical styles/fonts.
  const sheets = useRef<readonly string[]>([...stylesheets]);
  if (sheets.current.length !== stylesheets.length || stylesheets.some((css, index) => css !== sheets.current[index])) {
    sheets.current = [...stylesheets];
  }
  const stableSheets = sheets.current;

  useEffect(() => {
    if (!doc) return;
    const nodes = stableSheets.map(css => {
      const node = doc.createElement("style");
      node.dataset.isolatedSurfaceStyles = "";
      node.textContent = css;
      doc.head.append(node);
      return node;
    });
    return () => nodes.forEach(node => node.remove());
  }, [doc, stableSheets]);

  // Bubble phase: React controls inside the portal claim keys first; the host sees only the rest.
  // A framed touch never reaches the host document, so its move is forwarded non-passively.
  useEffect(() => {
    if (!doc) return;
    doc.addEventListener("keydown", forwardThemeSurfaceKey);
    doc.addEventListener("touchmove", forwardThemeSurfaceTouchMove, { passive: false });
    return () => {
      doc.removeEventListener("keydown", forwardThemeSurfaceKey);
      doc.removeEventListener("touchmove", forwardThemeSurfaceTouchMove);
    };
  }, [doc]);

  // Follow intrinsic content, but stop repeated two-size viewport feedback and cap growth.
  // A frozen surface still scrolls; trusted content/font/width changes resume measurement.
  useEffect(() => {
    const win = doc?.defaultView;
    const frame = win?.frameElement;
    if (!win || !wrapper || !frame) return;
    let cancelled = false;
    let frozen = false;
    let last = -1;
    let beforeLast = -1;
    let cycles = 0;
    let width = frame.getBoundingClientRect().width;
    // The host viewport below the visible section heading, not the frame itself: a minimum
    // height must not feed back into the content measurement that sets the frame height.
    const fillMinimum = () => {
      const section = frame.parentElement;
      const scroller = section?.closest<HTMLElement>(".phone-main");
      if (!section || !scroller) return Math.ceil(section?.getBoundingClientRect().height ?? 0);
      const style = win.getComputedStyle(scroller);
      const sectionStyle = win.getComputedStyle(section);
      const heading = Array.from(section.children).find((child) =>
        child.classList.contains("section-heading")
        && win.getComputedStyle(child).position !== "absolute"
        && win.getComputedStyle(child).display !== "none") as HTMLElement | undefined;
      const headingStyle = heading ? win.getComputedStyle(heading) : null;
      const headingSpace = heading && headingStyle
        ? heading.getBoundingClientRect().height
          + parseFloat(headingStyle.marginTop)
          + parseFloat(headingStyle.marginBottom)
        : 0;
      return Math.max(0, Math.floor(
        scroller.clientHeight
        - parseFloat(style.paddingTop)
        - parseFloat(style.paddingBottom)
        - parseFloat(sectionStyle.paddingTop)
        - parseFloat(sectionStyle.paddingBottom)
        - headingSpace,
      ));
    };
    const measure = () => {
      if (cancelled || frozen) return;
      if (fill) wrapper.style.minHeight = `${fillMinimum()}px`;
      const intrinsic = Math.ceil(wrapper.getBoundingClientRect().height);
      const next = Math.min(MAX_HEIGHT, intrinsic);
      if (next === last) return;
      cycles = next === beforeLast ? cycles + 1 : 0;
      if (cycles >= 3) {
        frozen = true;
        setSizeLimited(true);
        return;
      }
      beforeLast = last;
      last = next;
      setSizeLimited(intrinsic > MAX_HEIGHT);
      setHeight(previous => (previous === next ? previous : next));
    };
    const reset = () => {
      frozen = false;
      last = beforeLast = -1;
      cycles = 0;
      measure();
    };
    const resized = () => {
      // Only host-owned frame width can resume sizing, not a child scrollbar's width.
      const nextWidth = frame.getBoundingClientRect().width;
      if (nextWidth !== width) { width = nextWidth; reset(); }
      else measure();
    };
    const observer = new win.ResizeObserver(measure);
    const mutations = new win.MutationObserver(() => { if (frozen) reset(); });
    observer.observe(wrapper);
    mutations.observe(wrapper, { subtree: true, childList: true, characterData: true, attributes: true });
    measure();
    const fonts = doc.fonts;
    fonts?.ready.then(reset, () => {});
    fonts?.addEventListener("loadingdone", reset);
    win.addEventListener("resize", resized);
    return () => {
      cancelled = true;
      wrapper.style.removeProperty("min-height");
      observer.disconnect();
      mutations.disconnect();
      fonts?.removeEventListener("loadingdone", reset);
      win.removeEventListener("resize", resized);
    };
  }, [doc, wrapper, stableSheets, fill]);

  return <>
    <iframe
      title={title}
      className={className}
      sandbox="allow-same-origin allow-scripts"
      data-auto-size-limited={sizeLimited || undefined}
      srcDoc={FRAME_DOCUMENT}
      style={{ display: "block", width: "100%", border: 0, ...style, height }}
      onLoad={event => setDoc(event.currentTarget.contentDocument ?? null)}
    />
    {doc ? createPortal(
      <IsolatedThemeSurfaceProvider value={true}>
        <div ref={setWrapper} data-isolated-surface-root=""
          style={{ ...contentStyle, ...(fill ? { display: "flex", flexDirection: "column" } as const : { display: "flow-root" }) }}>{children}</div>
      </IsolatedThemeSurfaceProvider>,
      doc.body,
    ) : null}
  </>;
}

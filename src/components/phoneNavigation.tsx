import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
  TouchEvent as ReactTouchEvent,
} from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { registerThemeSurfaceTouchMoveHandler } from "../lib/themeSurfaceEvents";

const SWIPE_MIN = 48;
const SWIPE_RATIO = 1.5;
const EDGE_SLOP = 4;
// Movement below this stays a tap, so touchmove prevention cannot swallow ordinary clicks.
const TAP_SLOP = 10;
const CLICK_SUPPRESS_MS = 500;
const PHONE_SECTION_SWIPE_EXCLUSIONS = [
  "[data-phone-swipe-exclude]",
  "input:not([type='button']):not([type='checkbox']):not([type='radio']):not([type='submit']):not([type='reset']):not([type='image'])",
  "textarea, select, [contenteditable]:not([contenteditable='false'])",
  "[role='slider'], [role='spinbutton'], [role='textbox'], [role='searchbox'], [role='combobox'], [role='listbox'], [role='menu']",
  ".dial-face, .dropdown-menu, [data-presentation='slider'], [data-presentation='dial']",
].join(", ");

/** Swipe left -> next page (1), right -> previous (-1); short or diagonal drags are ignored. */
export function classifyPhoneSwipe(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) <= Math.abs(dy) * SWIPE_RATIO) return 0;
  return dx < 0 ? 1 : -1;
}

/** Swipe up -> next section (1), down -> previous (-1); glancing drags are ignored. */
export function classifyPhoneVerticalSwipe(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dy) < SWIPE_MIN || Math.abs(dy) <= Math.abs(dx) * SWIPE_RATIO) return 0;
  return dy < 0 ? 1 : -1;
}

export interface PhoneSectionEdges {
  short: boolean;
  atStart: boolean;
  atEnd: boolean;
}

/** Section edges in scroller-content coordinates; short sections count as both ends. */
export function phoneSectionEdges(
  section: { top: number; bottom: number },
  viewport: { top: number; bottom: number },
): PhoneSectionEdges {
  const short = section.bottom - section.top <= viewport.bottom - viewport.top + EDGE_SLOP;
  return {
    short,
    atStart: short || section.top >= viewport.top - EDGE_SLOP,
    atEnd: short || section.bottom <= viewport.bottom + EDGE_SLOP,
  };
}

/** One section step in the gesture direction; null at edges so sections never wrap. */
export function phoneSectionTarget(
  index: number,
  count: number,
  direction: -1 | 1,
  edges: Pick<PhoneSectionEdges, "atStart" | "atEnd">,
): number | null {
  if (direction === 1) return edges.atEnd && index + 1 < count ? index + 1 : null;
  return edges.atStart && index > 0 ? index - 1 : null;
}

/** Both axes leave drag/text controls alone; ordinary buttons and tiles can start navigation. */
export function isPhoneSectionSwipeExcluded(target: EventTarget | null): boolean {
  const node = target as { closest?: (selector: string) => unknown } | null;
  return (
    !node ||
    typeof node.closest !== "function" ||
    Boolean(node.closest(PHONE_SECTION_SWIPE_EXCLUSIONS))
  );
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/** Target page for a swipe delta; null at either end so pages never wrap. */
export function phonePageTarget(
  pageIds: string[],
  pageId: string,
  delta: number,
): string | null {
  const index = pageIds.indexOf(pageId);
  if (index < 0) return null;
  return pageIds[index + delta] ?? null;
}

interface PhoneNavigationOptions {
  pageId: string;
  pageIds: string[];
  sectionIds: string[];
  onPageChange: (pageId: string) => void;
  scrollerRef: RefObject<HTMLElement | null>;
}

export function usePhoneNavigation({
  pageId,
  pageIds,
  sectionIds,
  onPageChange,
  scrollerRef,
}: PhoneNavigationOptions) {
  const [sectionIndex, setSectionIndex] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const pointerId = useRef<number | null>(null);
  const pageTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const incomingPage = useRef<{ id: string; x: number } | null>(null);
  const pendingSection = useRef<number | null>(null);
  const pendingBehavior = useRef<"instant" | "smooth">("instant");
  // A smooth scroll's destination; scroll events must not move sectionIndex back mid-flight.
  const animationTarget = useRef<{ index: number; top: number } | null>(null);
  const suppressClick = useRef(false);
  const suppressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStart = useRef<{
    x: number;
    y: number;
    index: number;
    count: number;
    edges: PhoneSectionEdges;
    scrollTop: number;
    min: number;
    max: number;
    axis: "x" | "y" | null;
    paging: boolean;
    moved: boolean;
    document: Document;
  } | null>(null);
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const pageIdsRef = useRef(pageIds);
  pageIdsRef.current = pageIds;
  const sectionKey = sectionIds.join("|");
  const sectionMemory = useRef(new Map<string, string>());
  const lastPage = useRef<{ pageId: string; sectionIds: string[] } | null>(null);
  const restoreSection = useRef<number | null>(null);
  const sectionIndexRef = useRef(sectionIndex);
  sectionIndexRef.current = sectionIndex;

  const clearClickSuppression = useCallback(() => {
    suppressClick.current = false;
    if (suppressTimer.current !== null) {
      clearTimeout(suppressTimer.current);
      suppressTimer.current = null;
    }
  }, []);

  const suppressDragClick = useCallback(() => {
    suppressClick.current = true;
    if (suppressTimer.current !== null) clearTimeout(suppressTimer.current);
    suppressTimer.current = setTimeout(clearClickSuppression, CLICK_SUPPRESS_MS);
  }, [clearClickSuppression]);

  const resetPageDrag = useCallback(() => {
    if (pageTimer.current !== null) clearTimeout(pageTimer.current);
    pageTimer.current = null;
    incomingPage.current = null;
    const scroller = scrollerRef.current;
    scroller?.removeAttribute("data-phone-page-drag");
    scroller?.style.removeProperty("--phone-drag-x");
  }, [scrollerRef]);

  const movePage = useCallback((x: number, settling = false) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.dataset.phonePageDrag = settling && !prefersReducedMotion() ? "settling" : "tracking";
    scroller.style.setProperty("--phone-drag-x", `${x}px`);
  }, [scrollerRef]);

  // shortcut: no adjacent-page preview; add inert previews if continuous reveal is needed.
  const settlePage = (x = 0, target?: string) => {
    if (prefersReducedMotion()) {
      resetPageDrag();
      if (target) onPageChangeRef.current(target);
      return;
    }
    movePage(x, true);
    pageTimer.current = setTimeout(() => {
      pageTimer.current = null;
      if (target && pageIdsRef.current.includes(target)) {
        incomingPage.current = { id: target, x: -x };
        // A caller may decline navigation; don't leave the old page off-screen.
        pageTimer.current = setTimeout(resetPageDrag, 180);
        onPageChangeRef.current(target);
      } else resetPageDrag();
    }, 180);
  };

  useEffect(() => () => {
    clearClickSuppression();
    resetPageDrag();
  }, [clearClickSuppression, resetPageDrag]);

  const cancelSectionAnimation = useCallback(() => {
    if (animationTarget.current === null) return;
    animationTarget.current = null;
    const scroller = scrollerRef.current;
    scroller?.scrollTo({ top: scroller.scrollTop, behavior: "instant" });
  }, [scrollerRef]);

  useEffect(() => {
    setSectionIndex((current) =>
      Math.min(current, Math.max(0, sectionIds.length - 1)),
    );
  }, [sectionKey]);

  // Follow native scrolling after the finger lifts, so appearance never changes mid-gesture.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    let frame = 0;
    const sync = () => {
      frame = 0;
      if (touchStart.current || pendingSection.current !== null) return;
      const animating = animationTarget.current;
      if (animating) {
        // Arrival ends the animation; any section change only comes from the final position.
        if (Math.abs(scroller.scrollTop - animating.top) <= 1) {
          animationTarget.current = null;
          setSectionIndex((current) => (current === animating.index ? current : animating.index));
        }
        return;
      }
      const top = scroller.getBoundingClientRect().top + parseFloat(getComputedStyle(scroller).paddingTop);
      let nearest = 0;
      scroller.querySelectorAll<HTMLElement>("[data-phone-section]").forEach((el, index) => {
        if (el.getBoundingClientRect().top <= top + 4) nearest = index;
      });
      setSectionIndex((current) => (current === nearest ? current : nearest));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("touchend", onScroll, { passive: true });
    scroller.addEventListener("touchcancel", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("touchend", onScroll);
      scroller.removeEventListener("touchcancel", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [sectionKey, scrollerRef]);

  const alignSection = useCallback(
    (index: number, behavior: "instant" | "smooth" = "instant") => {
      const scroller = scrollerRef.current;
      const target = scroller?.querySelectorAll<HTMLElement>("[data-phone-section]")[index];
      if (!scroller || (!target && index !== 0)) return;
      const padding = parseFloat(getComputedStyle(scroller).paddingTop);
      // Returning to the first section also restores the page heading above it.
      const raw = index === 0 ? 0 : scroller.scrollTop + target!.getBoundingClientRect().top - scroller.getBoundingClientRect().top - padding;
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const top = Math.min(max, Math.max(0, raw));
      if (behavior === "smooth" && !prefersReducedMotion() && Math.abs(top - scroller.scrollTop) > 1) {
        animationTarget.current = { index, top };
        scroller.scrollTo({ top, behavior: "smooth" });
        return;
      }
      animationTarget.current = null;
      scroller.scrollTo({ top, behavior: "instant" });
    },
    [scrollerRef],
  );

  // Remember each page's section id on departure; restore it after the new page's layout commits.
  useLayoutEffect(() => {
    pointerId.current = null;
    touchStart.current = null;
    const incoming = incomingPage.current;
    resetPageDrag();
    if (incoming?.id === pageId) {
      movePage(incoming.x);
      // Flush the incoming position before enabling the completion transition.
      void scrollerRef.current?.offsetWidth;
      movePage(0, true);
      pageTimer.current = setTimeout(resetPageDrag, 180);
    }
    setAnnouncement("");
    const prior = lastPage.current;
    if (prior && prior.pageId !== pageId) {
      const departing = prior.sectionIds[sectionIndexRef.current];
      if (departing) sectionMemory.current.set(prior.pageId, departing);
    }
    for (const id of sectionMemory.current.keys()) {
      if (!pageIds.includes(id)) sectionMemory.current.delete(id);
    }
    lastPage.current = { pageId, sectionIds };
    const remembered = prior?.pageId === pageId
      ? prior.sectionIds[sectionIndexRef.current]
      : sectionMemory.current.get(pageId);
    const rememberedIndex = remembered ? sectionIds.indexOf(remembered) : -1;
    // A removed or unknown section falls back to the page start.
    const restore = rememberedIndex >= 0 ? rememberedIndex : 0;
    if (restore === sectionIndexRef.current) {
      pendingSection.current = null;
      pendingBehavior.current = "instant";
      restoreSection.current = null;
      alignSection(restore);
    } else {
      pendingSection.current = restore;
      restoreSection.current = restore;
      setSectionIndex(restore);
    }
  }, [pageId, sectionKey, alignSection, movePage, resetPageDrag, scrollerRef]);

  // Section appearance can change layout; align after it commits, without intermediate scroll states.
  useLayoutEffect(() => {
    if (restoreSection.current !== null) {
      // Wait for the restored section's state commit so layout reflects its appearance.
      if (sectionIndex !== restoreSection.current) return;
      // Page switches and remembered sections land instantly, not with an animation.
      alignSection(sectionIndex, "instant");
      restoreSection.current = null;
      pendingSection.current = null;
      pendingBehavior.current = "instant";
      return;
    }
    if (pendingSection.current === null) return;
    // Measure after this commit so a section's own appearance/layout is the target geometry.
    const behavior = pendingBehavior.current;
    pendingBehavior.current = "instant";
    const index = pendingSection.current;
    pendingSection.current = null;
    alignSection(index, behavior);
  });

  const goToSection = useCallback(
    (index: number) => {
      resetPageDrag();
      const target = scrollerRef.current?.querySelectorAll<HTMLElement>("[data-phone-section]")[index];
      if (!target) return;
      if (index === sectionIndex) alignSection(index, "smooth");
      else {
        pendingSection.current = index;
        pendingBehavior.current = "smooth";
      }
      setSectionIndex(index);
      const name = target.querySelector<HTMLElement>(".section-heading")?.textContent?.trim();
      setAnnouncement(name ? `Showing ${name}` : "");
    },
    [alignSection, resetPageDrag, scrollerRef, sectionIndex],
  );

  // Frame coordinates move with the section during tracking; compare in the host viewport.
  const point = useCallback((target: EventTarget | null, x: number, y: number) => {
    const doc = (target as Node | null)?.ownerDocument;
    const frame = doc !== scrollerRef.current?.ownerDocument ? doc?.defaultView?.frameElement : null;
    const rect = frame?.getBoundingClientRect();
    return { x: x + (rect?.left ?? 0), y: y + (rect?.top ?? 0) };
  }, [scrollerRef]);

  const beginDrag = (target: EventTarget | null, x: number, y: number) => {
    if (incomingPage.current) return;
    const offset = parseFloat(scrollerRef.current?.style.getPropertyValue("--phone-drag-x") ?? "0");
    if (pageTimer.current !== null && offset !== 0) return;
    resetPageDrag();
    cancelSectionAnimation();
    clearClickSuppression();
    const scroller = scrollerRef.current;
    if (!scroller || isPhoneSectionSwipeExcluded(target)) return;
    const sections = Array.from(scroller.querySelectorAll<HTMLElement>("[data-phone-section]"));
    const rect = scroller.getBoundingClientRect();
    const style = getComputedStyle(scroller);
    const viewport = {
      top: rect.top + parseFloat(style.paddingTop),
      bottom: rect.bottom - parseFloat(style.paddingBottom),
    };
    let index = 0;
    sections.forEach((section, current) => {
      if (section.getBoundingClientRect().top <= viewport.top + EDGE_SLOP) index = current;
    });
    const section = sections[index]?.getBoundingClientRect();
    const min = !section || index === 0 ? 0 : scroller.scrollTop + section.top - viewport.top;
    const max = section ? Math.max(min, scroller.scrollTop + section.bottom - viewport.bottom) : scroller.scrollHeight - scroller.clientHeight;
    touchStart.current = {
      ...point(target, x, y), index, count: sections.length,
      edges: section ? phoneSectionEdges(section, viewport) : { short: false, atStart: false, atEnd: false },
      scrollTop: scroller.scrollTop, min, max, axis: null, paging: false, moved: false,
      document: (target as Node).ownerDocument!,
    };
  };

  const moveDrag = useCallback((target: EventTarget | null, x: number, y: number) => {
    const from = touchStart.current;
    const scroller = scrollerRef.current;
    if (!from || !scroller || (target as Node | null)?.ownerDocument !== from.document) return false;
    const current = point(target, x, y);
    const dx = current.x - from.x;
    const dy = current.y - from.y;
    if (!from.moved && Math.max(Math.abs(dx), Math.abs(dy)) <= TAP_SLOP) return false;
    from.moved = true;
    suppressDragClick();
    if (!from.axis) {
      if (Math.abs(dx) > Math.abs(dy) * SWIPE_RATIO) from.axis = "x";
      else if (Math.abs(dy) > Math.abs(dx) * SWIPE_RATIO) from.axis = "y";
      else return false;
    }
    if (from.axis === "x") {
      const targetPage = phonePageTarget(pageIds, pageId, dx < 0 ? 1 : -1);
      movePage(Math.max(-scroller.clientWidth, Math.min(scroller.clientWidth, targetPage ? dx : dx * .2)));
    } else {
      const direction = dy < 0 ? 1 : -1;
      from.paging = direction === 1 ? from.edges.atEnd : from.edges.atStart;
      const next = phoneSectionTarget(from.index, from.count, direction, from.edges);
      const nextSection = next === null ? null : scroller.querySelectorAll<HTMLElement>("[data-phone-section]")[next];
      const nextTop = next === 0 ? 0 : nextSection
        ? scroller.scrollTop + nextSection.getBoundingClientRect().top - scroller.getBoundingClientRect().top - parseFloat(getComputedStyle(scroller).paddingTop)
        : from.scrollTop;
      const min = from.paging ? Math.min(from.scrollTop, nextTop) : from.min;
      const max = from.paging ? Math.max(from.scrollTop, nextTop) : from.max;
      scroller.scrollTo({ top: Math.max(min, Math.min(max, from.scrollTop - dy)), behavior: "instant" });
    }
    return true;
  }, [scrollerRef, point, suppressDragClick, movePage, pageId, pageIds]);

  const settleSection = useCallback((index: number, top: number) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const smooth = !prefersReducedMotion() && Math.abs(scroller.scrollTop - top) > 1;
    animationTarget.current = smooth ? { index, top } : null;
    scroller.scrollTo({ top, behavior: smooth ? "smooth" : "instant" });
  }, [scrollerRef]);

  const cancelDrag = useCallback(() => {
    const from = touchStart.current;
    touchStart.current = null;
    pointerId.current = null;
    resetPageDrag();
    if (from?.moved) suppressDragClick();
    if (from?.axis === "y" && from.paging) settleSection(from.index, from.scrollTop);
  }, [resetPageDrag, settleSection, suppressDragClick]);

  const finishDrag = (target: EventTarget | null, x: number, y: number) => {
    const current = point(target, x, y);
    moveDrag(target, x, y);
    const from = touchStart.current;
    touchStart.current = null;
    if (!from?.moved) return;
    suppressDragClick();
    const dx = current.x - from.x;
    const dy = current.y - from.y;
    if (from.axis === "x") {
      const direction = classifyPhoneSwipe(dx, 0);
      const next = direction ? phonePageTarget(pageIds, pageId, direction) : null;
      settlePage(next ? -direction * (scrollerRef.current?.clientWidth ?? 0) : 0, next ?? undefined);
    } else if (from.paging) {
      const direction = classifyPhoneVerticalSwipe(0, dy);
      const next = direction ? phoneSectionTarget(from.index, from.count, direction, from.edges) : null;
      if (next !== null) goToSection(next);
      else if (from.index === 0 && direction === -1 && from.edges.atStart) goToSection(0);
      else settleSection(from.index, from.scrollTop);
    }
  };

  // Touch owns both axes. Ignore its compatibility pointer stream (including pointercancel).
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    if (!event.isPrimary || event.button !== 0) { cancelDrag(); return; }
    touchStart.current = null;
    pointerId.current = null;
    beginDrag(event.target, event.clientX, event.clientY);
    if (touchStart.current) pointerId.current = event.pointerId;
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch" || pointerId.current !== event.pointerId) return;
    if (moveDrag(event.target, event.clientX, event.clientY)) {
      event.preventDefault();
      // Capture only after intentional movement, so an ordinary button still receives its click.
      if (event.buttons === 1) (event.target as Element).setPointerCapture(event.pointerId);
    }
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch" || pointerId.current !== event.pointerId) return;
    pointerId.current = null;
    finishDrag(event.target, event.clientX, event.clientY);
  };
  const onPointerCancel = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== "touch") cancelDrag();
  };

  const onTouchMove = useCallback((event: TouchEvent) => {
    if (event.touches.length !== 1) { cancelDrag(); return; }
    if (!event.cancelable) { cancelDrag(); return; }
    if (moveDrag(event.target, event.touches[0].clientX, event.touches[0].clientY)) event.preventDefault();
  }, [cancelDrag, moveDrag]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => scroller.removeEventListener("touchmove", onTouchMove);
  }, [pageId, sectionKey, onTouchMove, scrollerRef]);
  useEffect(() => registerThemeSurfaceTouchMoveHandler(onTouchMove), [onTouchMove]);

  const onTouchStart = (event: ReactTouchEvent<HTMLElement>) => {
    if (event.touches.length !== 1) { cancelDrag(); return; }
    touchStart.current = null;
    beginDrag(event.target, event.touches[0].clientX, event.touches[0].clientY);
  };
  const onTouchEnd = (event: ReactTouchEvent<HTMLElement>) => {
    if (event.touches.length !== 0 || event.changedTouches.length !== 1) { cancelDrag(); return; }
    finishDrag(event.target, event.changedTouches[0].clientX, event.changedTouches[0].clientY);
  };

  const onClickCapture = (event: ReactMouseEvent<HTMLElement>) => {
    // Keyboard clicks have detail 0 and must never be swallowed by a preceding swipe.
    if (!suppressClick.current || event.detail === 0) return;
    clearClickSuppression();
    event.preventDefault();
    event.stopPropagation();
  };

  return {
    sectionIndex,
    announcement,
    goToSection,
    pagerProps: {
      "data-phone-pager": true,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.pointerType !== "touch" && pointerId.current === event.pointerId) cancelDrag();
      },
      onClickCapture,
      onTouchStart,
      onTouchEnd,
      onTouchCancel: cancelDrag,
    },
  };
}

export function PhoneNavigationIndicators({
  pages, pageId, onPageSelect, sections, sectionIndex, onSectionSelect, scrollerRef,
}: {
  pages: { id: string; name: string }[];
  pageId: string;
  onPageSelect: (id: string) => void;
  sections: { id: string; name: string }[];
  sectionIndex: number;
  onSectionSelect: (index: number) => void;
  scrollerRef: RefObject<HTMLElement | null>;
}) {
  const [visible, setVisible] = useState(true);
  const activePageButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const reveal = () => {
      setVisible(true);
      clearTimeout(timer);
      timer = setTimeout(() => setVisible(false), 3000);
    };
    const scroller = scrollerRef.current;
    reveal();
    const events = ["pointerdown", "touchstart", "scroll"] as const;
    events.forEach((event) => scroller?.addEventListener(event, reveal, { passive: true }));
    return () => {
      clearTimeout(timer);
      events.forEach((event) => scroller?.removeEventListener(event, reveal));
    };
  }, [pageId, sectionIndex, pages.length, sections.length, scrollerRef]);

  const showPages = pages.length > 1;
  const showSections = sections.length > 1;
  if (!showPages && !showSections) return null;
  const pageIndex = Math.max(0, pages.findIndex((page) => page.id === pageId));
  const currentSection = sections[sectionIndex];
  const sectionDescription = currentSection ? `${currentSection.name}, section ${sectionIndex + 1} of ${sections.length}` : undefined;

  return (
    <div className="phone-navigation-indicators" data-visible={visible}
      onPointerDownCapture={(event) => { event.currentTarget.dataset.pointerFocus = ""; }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) delete event.currentTarget.dataset.pointerFocus;
      }}
      onKeyDownCapture={(event) => { delete event.currentTarget.dataset.pointerFocus; }}>
      <nav className="phone-position-dots" aria-label="Page and section navigation">
        <div className="phone-position-rail" data-axis="page"
          style={{ transform: `translateX(${-pageIndex * 28}px)` }}>
        {showPages && pages.map((page, index) => (
          <button key={`page-${page.id}`} type="button" className="phone-position-dot" data-axis="page"
            ref={index === pageIndex ? activePageButton : undefined}
            style={{ left: index * 28 }}
            aria-label={`${page.name}, page ${index + 1} of ${pages.length}`}
            aria-current={index === pageIndex ? "page" : undefined}
            aria-description={index === pageIndex ? sectionDescription : undefined}
            onClick={() => onPageSelect(page.id)}>
            <span aria-hidden="true" />
          </button>
        ))}
        </div>
        <div key={pageId} className="phone-position-rail" data-axis="section"
          style={{ transform: `translateY(${-sectionIndex * 28}px)` }}>
        {showSections && sections.map((section, index) => (
          <button key={`section-${section.id}`} type="button" className="phone-position-dot" data-axis="section"
            style={{ top: index * 28 }}
            data-shared={showPages && index === sectionIndex || undefined}
            aria-hidden={showPages && index === sectionIndex || undefined}
            tabIndex={showPages && index === sectionIndex ? -1 : 0}
            aria-label={`${section.name}, section ${index + 1} of ${sections.length}`}
            aria-current={index === sectionIndex ? "step" : undefined}
            onClick={() => {
              if (showPages) activePageButton.current?.focus();
              onSectionSelect(index);
            }}>
            <span aria-hidden="true" />
          </button>
        ))}
        </div>
      </nav>
    </div>
  );
}

export function PhoneSectionNav({
  count,
  index,
  onSelect,
  announcement,
}: {
  count: number;
  index: number;
  onSelect: (index: number) => void;
  announcement: string;
}) {
  if (count < 2) return null;
  const current = Math.min(index, count - 1);
  return (
    <nav className="phone-section-nav" aria-label="Page sections">
      <button
        type="button"
        className="icon-button phone-section-step"
        aria-label="Previous section"
        disabled={current <= 0}
        onClick={() => onSelect(current - 1)}
      >
        <ChevronUp size={18} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="icon-button phone-section-step"
        aria-label="Next section"
        disabled={current >= count - 1}
        onClick={() => onSelect(current + 1)}
      >
        <ChevronDown size={18} aria-hidden="true" />
      </button>
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
    </nav>
  );
}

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
  ".dial-face, .dropdown-menu",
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

/** True when a gesture starts on a control that owns its own drag/click behavior. */
export function isPhoneControlTarget(target: EventTarget | null): boolean {
  const node = target as { closest?: (selector: string) => unknown } | null;
  return (
    !node ||
    typeof node.closest !== "function" ||
    Boolean(
      node.closest(
        "button, a, input, select, textarea, label, dialog, [contenteditable]:not([contenteditable='false']), [role='slider'], [role='button'], [role='switch'], .control-tile, .dial-face",
      ),
    )
  );
}

/**
 * Vertical gestures exclude only controls that own their drag or text input. Ordinary buttons,
 * toggles and tile surfaces let a deliberate swipe page, so the gesture is not lost over them.
 */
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
  const start = useRef<{ x: number; y: number; pointerId: number } | null>(null);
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
  } | null>(null);
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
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

  useEffect(() => () => clearClickSuppression(), [clearClickSuppression]);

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
      if (!scroller || !target) return;
      const padding = parseFloat(getComputedStyle(scroller).paddingTop);
      // Returning to the first section also restores the page heading above it.
      const raw = index === 0 ? 0 : scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - padding;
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
    start.current = null;
    touchStart.current = null;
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
  }, [pageId, sectionKey, alignSection]);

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
    [alignSection, scrollerRef, sectionIndex],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) {
      start.current = null;
      return;
    }
    cancelSectionAnimation();
    clearClickSuppression();
    start.current = isPhoneControlTarget(event.target)
      ? null
      : { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const from = start.current;
    start.current = null;
    if (!from || !event.isPrimary || event.pointerId !== from.pointerId) return;
    const delta = classifyPhoneSwipe(event.clientX - from.x, event.clientY - from.y);
    if (!delta) return;
    const target = phonePageTarget(pageIds, pageId, delta);
    if (target) onPageChangeRef.current(target);
  };

  const onPointerCancel = () => {
    start.current = null;
  };

  // Own vertical gestures so native momentum cannot carry tall sections across a boundary.
  // Deltas only: a framed touch reports frame-relative coordinates, section geometry stays host.
  const onTouchMove = useCallback((event: TouchEvent) => {
    const from = touchStart.current;
    if (event.touches.length !== 1) {
      touchStart.current = null;
      return;
    }
    if (!from) return;
    const dx = event.touches[0].clientX - from.x;
    const dy = event.touches[0].clientY - from.y;
    if (Math.abs(dy) <= Math.abs(dx) * SWIPE_RATIO) return;
    // Leave a tap with slight drift to the control, then own the native scroll.
    if (Math.abs(dy) <= TAP_SLOP) return;
    if (!event.cancelable) return;
    event.preventDefault();
    if ((dy < 0 && from.edges.atEnd) || (dy > 0 && from.edges.atStart)) return;
    const scroller = scrollerRef.current;
    const section = scroller?.querySelectorAll<HTMLElement>("[data-phone-section]")[from.index];
    if (!scroller || !section) return;
    const rect = section.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    const style = getComputedStyle(scroller);
    const min = from.index === 0 ? 0 : scroller.scrollTop + rect.top - viewport.top - parseFloat(style.paddingTop);
    const max = Math.max(min, scroller.scrollTop + rect.bottom - viewport.bottom + parseFloat(style.paddingBottom));
    scroller.scrollTo({ top: Math.max(min, Math.min(max, from.scrollTop - dy)), behavior: "instant" });
  }, [scrollerRef]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => scroller.removeEventListener("touchmove", onTouchMove);
  }, [pageId, sectionKey, onTouchMove, scrollerRef]);

  // A themed section is a same-origin frame whose touchmove never reaches the scroller listener.
  useEffect(() => registerThemeSurfaceTouchMoveHandler(onTouchMove), [onTouchMove]);

  const onTouchStart = (event: ReactTouchEvent<HTMLElement>) => {
    cancelSectionAnimation();
    clearClickSuppression();
    if (event.touches.length !== 1 || isPhoneSectionSwipeExcluded(event.target)) {
      touchStart.current = null;
      return;
    }
    const scroller = scrollerRef.current;
    if (!scroller) {
      touchStart.current = null;
      return;
    }
    const sections = Array.from(scroller.querySelectorAll<HTMLElement>("[data-phone-section]"));
    if (!sections.length) {
      touchStart.current = null;
      return;
    }
    const touch = event.touches[0];
    const scrollerRect = scroller.getBoundingClientRect();
    const style = getComputedStyle(scroller);
    const viewport = {
      top: scrollerRect.top + parseFloat(style.paddingTop),
      bottom: scrollerRect.bottom - parseFloat(style.paddingBottom),
    };
    let index = 0;
    sections.forEach((section, current) => {
      if (section.getBoundingClientRect().top <= viewport.top + EDGE_SLOP) index = current;
    });
    touchStart.current = {
      x: touch.clientX,
      y: touch.clientY,
      index,
      count: sections.length,
      edges: phoneSectionEdges(sections[index].getBoundingClientRect(), viewport),
      scrollTop: scroller.scrollTop,
    };
  };

  const onTouchEnd = (event: ReactTouchEvent<HTMLElement>) => {
    const from = touchStart.current;
    touchStart.current = null;
    if (!from || event.touches.length !== 0 || event.changedTouches.length !== 1) return;
    const touch = event.changedTouches[0];
    const direction = classifyPhoneVerticalSwipe(touch.clientX - from.x, touch.clientY - from.y);
    if (!direction) return;
    // A deliberate swipe must not turn into the control's click when the finger lifts.
    suppressClick.current = true;
    if (suppressTimer.current !== null) clearTimeout(suppressTimer.current);
    suppressTimer.current = setTimeout(() => {
      suppressClick.current = false;
      suppressTimer.current = null;
    }, CLICK_SUPPRESS_MS);
    const target = phoneSectionTarget(from.index, from.count, direction, from.edges);
    if (target !== null) goToSection(target);
    else if (from.index === 0 && direction === -1 && from.edges.atStart) goToSection(0);
  };

  const onTouchCancel = () => {
    start.current = null;
    touchStart.current = null;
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
      onPointerDown,
      onPointerUp,
      onPointerCancel,
      onClickCapture,
      onTouchStart,
      onTouchEnd,
      onTouchCancel,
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

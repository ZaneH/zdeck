import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";
import { ChevronDown } from "lucide-react";
import { useExclusiveMenu } from "../lib/useExclusiveMenu";

export interface DropdownOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

/**
 * Shared text dropdown for choosing a value. Mirrors the inspector's icon
 * disclosure: a bordered trigger with a value and a menu of checked rows.
 */
export function Dropdown({ label, value, options, onChange, disabled = false, actionMenu = false, contextTarget }: {
  label: string;
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  actionMenu?: boolean;
  contextTarget?: RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({ above: false, maxHeight: 280 });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const current = options.find((option) => option.value === value) ?? options[0];
  const close = () => {
    setOpen(false);
    if (contextTarget) contextTarget.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    else trigger.current?.focus();
  };
  useExclusiveMenu(open, () => setOpen(false));

  useEffect(() => {
    const target = contextTarget?.current;
    if (!target) return;
    const openMenu = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!disabled) setOpen(true);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openMenu(event);
    };
    target.addEventListener("contextmenu", openMenu);
    target.addEventListener("keydown", keyboard);
    return () => { target.removeEventListener("contextmenu", openMenu); target.removeEventListener("keydown", keyboard); };
  }, [contextTarget, disabled]);

  useLayoutEffect(() => {
    if (!open || !root.current || !menu.current) return;
    const viewport = root.current.ownerDocument.defaultView;
    if (!viewport) return;
    const place = () => {
      const rect = (contextTarget?.current ?? trigger.current!).getBoundingClientRect();
      let top = 4, bottom = viewport.innerHeight - 4;
      for (let parent = root.current!.parentElement; parent; parent = parent.parentElement) {
        if (!/(auto|scroll|hidden|clip)/.test(viewport.getComputedStyle(parent).overflowY)) continue;
        const bounds = parent.getBoundingClientRect();
        top = Math.max(top, bounds.top + 4); bottom = Math.min(bottom, bounds.bottom - 4);
      }
      const below = bottom - rect.bottom - 4, above = rect.top - top - 4;
      const flip = below < Math.min(280, menu.current!.scrollHeight) && above > below;
      setPlacement({ above: flip, maxHeight: Math.max(48, Math.min(280, flip ? above : below)) });
    };
    place();
    viewport.addEventListener("resize", place);
    viewport.addEventListener("scroll", place, true);
    return () => { viewport.removeEventListener("resize", place); viewport.removeEventListener("scroll", place, true); };
  }, [open, contextTarget]);

  useEffect(() => {
    if (!open || !root.current) return;
    const owner = root.current.ownerDocument;
    menu.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus();
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    owner.addEventListener("pointerdown", outside);
    return () => owner.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <div
      className={`dropdown${actionMenu ? " dropdown-actions" : ""}${contextTarget ? " dropdown-context" : ""}`} ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        if (!open && !disabled && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          event.preventDefault();
          setOpen(true);
        }
      }}
    >
      <button
        ref={trigger} type="button" className={contextTarget ? "dropdown-trigger sr-only" : "dropdown-trigger"}
        tabIndex={contextTarget ? -1 : undefined}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        aria-label={actionMenu ? label : `${label}: ${current?.label ?? ""}`} aria-description={actionMenu ? undefined : current?.description} disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <span className="dropdown-label">{label}</span>
        {!actionMenu ? <span className="dropdown-value">{current?.label}</span> : null}
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div
          ref={menu} id={id} className={`dropdown-menu${placement.above ? " is-above" : ""}`} style={{ maxHeight: placement.maxHeight }} role="menu" aria-label={label}
          onKeyDown={(event) => {
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const rows = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []);
            const index = rows.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
              : (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
            rows[next]?.focus();
          }}
        >
          {options.map((option) => (
            <button
              key={option.value} type="button" role={actionMenu ? "menuitem" : "menuitemradio"} tabIndex={-1}
              aria-checked={actionMenu ? undefined : option.value === value} aria-label={option.label} aria-description={option.description}
              aria-disabled={option.disabled || undefined}
              onClick={() => { if (!option.disabled) { close(); onChange(option.value); } }}
            >
              <span className="dropdown-option-copy"><span className="dropdown-option-label">{option.label}</span>{option.description ? <span className="dropdown-option-description">{option.description}</span> : null}</span>
              {!actionMenu ? <span className="dropdown-check" aria-hidden="true">{option.value === value ? "✓" : ""}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

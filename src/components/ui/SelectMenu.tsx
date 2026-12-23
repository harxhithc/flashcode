import {
  Component,
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
} from "solid-js";
import { Portal } from "solid-js/web";
import { Check, ChevronDown, Search } from "lucide-solid";

export interface SelectOption {
  value: string;
  label: string;
  badge?: string;
}

export interface SelectMenuProps {
  id?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  size?: "xs" | "sm" | "md";
  menuAlign?: "left" | "right";
  minMenuWidth?: number;
  class?: string;
  triggerClass?: string;
  monospace?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
}

interface MenuGeometry {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
  flippedUp: boolean;
}

const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 4;
const PREFERRED_MAX_HEIGHT = 248;

export const SelectMenu: Component<SelectMenuProps> = (props) => {
  let triggerRef: HTMLButtonElement | undefined;
  let menuRef: HTMLDivElement | undefined;
  let searchRef: HTMLInputElement | undefined;
  let listRef: HTMLDivElement | undefined;

  const listboxId = `select-menu-${createUniqueId()}`;
  const [isOpen, setIsOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [activeIdx, setActiveIdx] = createSignal(0);
  const [geom, setGeom] = createSignal<MenuGeometry>({
    top: 0,
    left: 0,
    width: 180,
    maxHeight: PREFERRED_MAX_HEIGHT,
    flippedUp: false,
  });

  const isSearchable = createMemo(() =>
    props.searchable !== undefined ? props.searchable : props.options.length >= 6
  );

  const filteredOptions = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return props.options;
    return props.options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) || opt.value.toLowerCase().includes(q)
    );
  });

  const selectedOption = createMemo(() =>
    props.options.find((opt) => opt.value === props.value)
  );

  const updateGeometry = () => {
    if (!triggerRef) return;
    const rect = triggerRef.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN - TRIGGER_GAP;
    const spaceAbove = rect.top - VIEWPORT_MARGIN - TRIGGER_GAP;
    const flippedUp = spaceBelow < 180 && spaceAbove > spaceBelow;

    const availableVertical = flippedUp ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(112, Math.min(PREFERRED_MAX_HEIGHT, availableVertical));

    const maxAllowedWidth = Math.max(120, vw - VIEWPORT_MARGIN * 2);
    const width = Math.min(
      maxAllowedWidth,
      Math.max(rect.width, props.minMenuWidth || 0)
    );

    let left =
      props.menuAlign === "right" ? rect.right - width : rect.left;
    left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(left, vw - width - VIEWPORT_MARGIN)
    );

    if (flippedUp) {
      setGeom({
        bottom: vh - rect.top + TRIGGER_GAP,
        left,
        width,
        maxHeight,
        flippedUp: true,
      });
    } else {
      setGeom({
        top: rect.bottom + TRIGGER_GAP,
        left,
        width,
        maxHeight,
        flippedUp: false,
      });
    }
  };

  const closeMenu = (restoreFocus = false) => {
    setIsOpen(false);
    setQuery("");
    if (restoreFocus) {
      triggerRef?.focus();
    }
  };

  const openMenu = () => {
    if (props.disabled) return;
    updateGeometry();
    setQuery("");
    const idx = props.options.findIndex((o) => o.value === props.value);
    setActiveIdx(idx >= 0 ? idx : 0);
    setIsOpen(true);

    requestAnimationFrame(() => {
      updateGeometry();
      if (isSearchable()) {
        searchRef?.focus();
      } else {
        listRef?.focus();
      }
      const selectedEl = listRef?.querySelector('[data-selected="true"]') as HTMLElement | null;
      selectedEl?.scrollIntoView({ block: "nearest" });
    });
  };

  const selectValue = (val: string) => {
    props.onChange(val);
    closeMenu(true);
  };

  createEffect(() => {
    if (!isOpen()) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef?.contains(target) || menuRef?.contains(target)) return;
      closeMenu(false);
    };

    const onViewportChange = (e: Event) => {
      if (e.target instanceof Node && menuRef?.contains(e.target)) return;
      updateGeometry();
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);

    onCleanup(() => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    });
  });

  // Clamp active highlight index when filtered list shrinks
  createEffect(() => {
    const len = filteredOptions().length;
    if (len === 0) {
      setActiveIdx(0);
    } else if (activeIdx() >= len) {
      setActiveIdx(len - 1);
    }
  });

  const scrollActiveIntoView = (idx: number) => {
    const row = listRef?.querySelector(`[data-idx="${idx}"]`) as HTMLElement | null;
    row?.scrollIntoView({ block: "nearest" });
  };

  const handleMenuKeyDown = (e: KeyboardEvent) => {
    const opts = filteredOptions();
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
      return;
    }
    if (e.key === "Tab") {
      closeMenu(false);
      return;
    }
    if (opts.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = (activeIdx() + 1) % opts.length;
      setActiveIdx(next);
      scrollActiveIntoView(next);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = (activeIdx() - 1 + opts.length) % opts.length;
      setActiveIdx(prev);
      scrollActiveIntoView(prev);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveIdx(0);
      scrollActiveIntoView(0);
    } else if (e.key === "End") {
      e.preventDefault();
      const last = opts.length - 1;
      setActiveIdx(last);
      scrollActiveIntoView(last);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = opts[activeIdx()];
      if (chosen) selectValue(chosen.value);
    }
  };

  const handleTriggerKeyDown = (e: KeyboardEvent) => {
    if (props.disabled) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (isOpen()) {
        closeMenu(true);
      } else {
        openMenu();
      }
    }
  };

  const sizeClass = () => {
    if (props.size === "xs") return "h-6 px-2 text-[11px] rounded";
    if (props.size === "sm") return "h-7 px-2.5 text-xs rounded";
    return "px-2.5 py-1.5 text-xs rounded-lg";
  };

  return (
    <div class={`relative ${props.class || ""}`}>
      <button
        ref={triggerRef}
        id={props.id}
        type="button"
        role="combobox"
        aria-expanded={isOpen()}
        aria-controls={listboxId}
        aria-haspopup="listbox"
        aria-label={props.ariaLabel}
        disabled={props.disabled}
        onClick={() => (isOpen() ? closeMenu(false) : openMenu())}
        onKeyDown={handleTriggerKeyDown}
        class={`w-full flex items-center justify-between gap-2 bg-bg-canvas border text-left transition-colors focus-visible:outline-none cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${sizeClass()} ${
          isOpen()
            ? "border-accent text-text-primary"
            : "border-border-subtle hover:border-border-strong text-text-primary"
        } ${props.monospace ? "font-mono" : "font-sans"} ${props.triggerClass || ""}`}
      >
        <span class="truncate flex-1 min-w-0 ui-trim">
          {selectedOption()?.label ?? props.value ?? props.placeholder ?? "Select..."}
        </span>
        <ChevronDown
          size={props.size === "xs" ? 11 : 13}
          class={`shrink-0 text-text-muted transition-transform duration-150 ${
            isOpen() ? "rotate-180 text-accent-text" : ""
          }`}
        />
      </button>

      <Show when={isOpen()}>
        <Portal>
          <div
            ref={menuRef}
            data-select-menu-portal="true"
            onKeyDown={handleMenuKeyDown}
            style={{
              position: "fixed",
              "z-index": 9999,
              top: geom().top !== undefined ? `${geom().top}px` : undefined,
              bottom: geom().bottom !== undefined ? `${geom().bottom}px` : undefined,
              left: `${geom().left}px`,
              width: `${geom().width}px`,
              "transform-origin": geom().flippedUp ? "bottom center" : "top center",
            }}
            class="bg-bg-elevated/98 backdrop-blur-md border border-border-strong rounded-lg shadow-[0_14px_38px_rgba(0,0,0,0.45)] overflow-hidden flex flex-col fc-popover-enter"
          >
            <Show when={isSearchable()}>
              <div class="flex items-center gap-1.5 px-2.5 py-1.5 border-b border-border-subtle bg-bg-canvas focus-within:border-accent shrink-0 transition-colors">
                <Search size={11} class="text-text-muted shrink-0" />
                <input
                  ref={searchRef}
                  type="text"
                  value={query()}
                  onInput={(e) => {
                    setQuery(e.currentTarget.value);
                    setActiveIdx(0);
                  }}
                  placeholder={props.searchPlaceholder || "Filter..."}
                  class="w-full bg-transparent text-[11px] text-text-primary placeholder:text-text-placeholder focus:outline-none font-sans"
                />
              </div>
            </Show>

            <div
              ref={listRef}
              id={listboxId}
              role="listbox"
              tabIndex={-1}
              style={{ "max-height": `${geom().maxHeight}px` }}
              class="overflow-y-auto p-1 space-y-0.5 focus-visible:outline-none overscroll-contain"
            >
              <Show
                when={filteredOptions().length > 0}
                fallback={
                  <div class="px-2.5 py-2 text-[11px] text-text-muted text-center font-sans">
                    No matching options
                  </div>
                }
              >
                <For each={filteredOptions()}>
                  {(opt, idx) => {
                    const isSelected = () => opt.value === props.value;
                    const isHighlighted = () => idx() === activeIdx();
                    return (
                      <button
                        type="button"
                        role="option"
                        data-idx={idx()}
                        data-selected={isSelected() ? "true" : "false"}
                        aria-selected={isSelected()}
                        onMouseEnter={() => setActiveIdx(idx())}
                        onClick={() => selectValue(opt.value)}
                        class={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left text-[11.5px] transition-colors cursor-pointer ${
                          isSelected()
                            ? "bg-[#00F0FF]/12 text-accent-text font-medium"
                            : isHighlighted()
                            ? "bg-bg-hover text-text-primary"
                            : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                        } ${props.monospace ? "font-mono" : "font-sans"}`}
                      >
                        <span class="truncate flex-1 min-w-0 ui-trim">{opt.label}</span>
                        <span class="flex items-center gap-1.5 shrink-0">
                          <Show when={opt.badge}>
                            <span class="text-[9px] px-1 py-0.2 rounded bg-bg-hover text-text-muted font-sans ui-trim">
                              {opt.badge}
                            </span>
                          </Show>
                          <Show when={isSelected()}>
                            <Check size={12} class="text-accent-text" />
                          </Show>
                        </span>
                      </button>
                    );
                  }}
                </For>
              </Show>
            </div>
          </div>
        </Portal>
      </Show>
    </div>
  );
};

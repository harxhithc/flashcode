import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import {
  SETTINGS_KEYS,
  getNumberSetting,
  setNumberSetting,
} from "../../services/settingsStore";
import {
  CONSOLE_LINE_HEIGHT,
  clampConsolePanelHeight,
  computeConsoleViewport,
  nextUserScrolledUpState,
  sliceVisibleLogs,
} from "../../services/ui/consoleViewport.ts";
import { recordRafScrollWrite } from "../../services/perfTrace.ts";
import type { IndexedLogs } from "../../services/ui/logBuffer.ts";

export interface UseConsoleVirtualizerOptions {
  logs: Accessor<readonly string[] | IndexedLogs>;
  logVersion: Accessor<number>;
  isOpen: Accessor<boolean>;
  isTerminalView: Accessor<boolean>;
  autoScrollEnabled: Accessor<boolean>;
}

/**
 * Owns console panel height resizing, virtualized scroll window math,
 * ResizeObserver tracking, and direction-aware stick-to-bottom auto-scroll.
 */
export function useConsoleVirtualizer(options: UseConsoleVirtualizerOptions) {
  let scrollRef: HTMLDivElement | undefined;
  let scrollFrameId: number | null = null;
  let isProgrammaticScroll = false;
  let prevScrollTop = 0;

  const [panelHeight, setPanelHeight] = createSignal<number>(240);
  const [isMaximized, setIsMaximized] = createSignal<boolean>(false);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(200);
  const [userScrolledUp, setUserScrolledUp] = createSignal(false);

  const loadInitialPanelHeight = () => {
    const maxHeight = typeof window !== "undefined" ? window.innerHeight - 80 : 600;
    setPanelHeight(getNumberSetting(SETTINGS_KEYS.CONSOLE_HEIGHT, 240, 120, maxHeight));
  };

  const range = createMemo(() => {
    void options.logVersion();
    return computeConsoleViewport(
      options.logs().length,
      scrollTop(),
      viewportHeight(),
      CONSOLE_LINE_HEIGHT,
      10
    );
  });

  const topSpacerHeight = () => range().topSpacerHeight;
  const bottomSpacerHeight = () => range().bottomSpacerHeight;
  const visibleLogs = createMemo(() => {
    void options.logVersion();
    return sliceVisibleLogs(options.logs(), range());
  });

  const updateViewportHeight = (nextHeight: number) => {
    if (nextHeight > 0 && nextHeight !== viewportHeight()) {
      setViewportHeight(nextHeight);
    }
  };

  const scrollToBottomProgrammatic = () => {
    if (!scrollRef) return;
    isProgrammaticScroll = true;
    updateViewportHeight(scrollRef.clientHeight);
    scrollRef.scrollTop = scrollRef.scrollHeight;
    prevScrollTop = scrollRef.scrollTop;
    setScrollTop(scrollRef.scrollTop);
    queueMicrotask(() => {
      isProgrammaticScroll = false;
    });
  };

  const scrollToBottom = () => {
    setUserScrolledUp(false);
    scrollToBottomProgrammatic();
  };

  const resetScrollPosition = () => {
    setUserScrolledUp(false);
    prevScrollTop = 0;
    setScrollTop(0);
  };

  const onContainerScroll = (e: Event) => {
    const target = e.currentTarget as HTMLDivElement;
    const st = target.scrollTop;
    setScrollTop(st);
    updateViewportHeight(target.clientHeight);
    setUserScrolledUp(
      nextUserScrolledUpState({
        currentlyScrolledUp: userScrolledUp(),
        isProgrammaticScroll,
        scrollTop: st,
        prevScrollTop,
        scrollHeight: target.scrollHeight,
        clientHeight: target.clientHeight,
      })
    );
    prevScrollTop = st;
  };

  const [scrollElement, setScrollElement] = createSignal<HTMLDivElement | undefined>(undefined);
  const bindScrollRef = (el: HTMLDivElement | undefined) => {
    scrollRef = el;
    setScrollElement(el);
  };

  createEffect(() => {
    const el = scrollElement();
    if (!options.isOpen() || !options.isTerminalView() || !el || typeof ResizeObserver === "undefined") {
      return;
    }
    const ro = new ResizeObserver(() => {
      updateViewportHeight(el.clientHeight);
      if (options.autoScrollEnabled() && !userScrolledUp()) {
        scrollToBottomProgrammatic();
      }
    });
    ro.observe(el);
    onCleanup(() => ro.disconnect());
  });

  createEffect(() => {
    void options.logVersion();
    void options.logs().length;
    if (
      options.isOpen() &&
      options.autoScrollEnabled() &&
      !userScrolledUp() &&
      scrollRef &&
      options.isTerminalView()
    ) {
      if (typeof requestAnimationFrame === "function") {
        if (scrollFrameId === null) {
          scrollFrameId = requestAnimationFrame(() => {
            scrollFrameId = null;
            if (scrollRef && options.autoScrollEnabled() && !userScrolledUp()) {
              recordRafScrollWrite();
              scrollToBottomProgrammatic();
            }
          });
        }
      } else {
        recordRafScrollWrite();
        scrollToBottomProgrammatic();
      }
    }
  });

  onCleanup(() => {
    if (scrollFrameId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollFrameId);
      scrollFrameId = null;
    }
  });

  const applyAndPersistPanelHeight = (nextHeight: number) => {
    const winH = typeof window !== "undefined" ? window.innerHeight : 700;
    const clamped = clampConsolePanelHeight(nextHeight, winH);
    setPanelHeight(clamped);
    setNumberSetting(SETTINGS_KEYS.CONSOLE_HEIGHT, clamped);
  };

  const handleResizeStart = (e: MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = panelHeight();
    document.body.style.cursor = "ns-resize";
    document.body.style.userSelect = "none";

    const onMouseMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      setPanelHeight(clampConsolePanelHeight(startH + delta, window.innerHeight));
    };

    const onMouseUp = () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      setNumberSetting(SETTINGS_KEYS.CONSOLE_HEIGHT, panelHeight());
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  return {
    panelHeight,
    isMaximized,
    setIsMaximized,
    userScrolledUp,
    topSpacerHeight,
    bottomSpacerHeight,
    visibleLogs,
    loadInitialPanelHeight,
    bindScrollRef,
    onContainerScroll,
    scrollToBottom,
    resetScrollPosition,
    applyAndPersistPanelHeight,
    handleResizeStart,
  };
}

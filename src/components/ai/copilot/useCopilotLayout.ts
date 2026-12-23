import { createEffect, createSignal, onCleanup } from "solid-js";

export interface UseCopilotLayoutOptions {
  width: () => number | (() => number) | undefined;
  onWidthChange: ((width: number) => void) | undefined;
  onResetWidth: (() => void) | undefined;
  messageCount: () => number;
  isThinking: () => boolean;
}

export function useCopilotLayout(options: UseCopilotLayoutOptions) {
  let chatInputRef: HTMLTextAreaElement | undefined;
  let chatContainerRef: HTMLDivElement | undefined;
  let messagesEndRef: HTMLDivElement | undefined;
  let activeMoveListener: ((ev: MouseEvent) => void) | null = null;
  let activeUpListener: (() => void) | null = null;

  const [userScrolledUp, setUserScrolledUp] = createSignal<boolean>(false);
  const [isResizing, setIsResizing] = createSignal<boolean>(false);
  const [drawerRef, setDrawerRef] = createSignal<HTMLElement | null>(null);

  const getWidth = () => {
    const rawProp = options.width();
    const raw = typeof rawProp === "function" ? rawProp() : rawProp;
    return typeof raw === "number" && !isNaN(raw) ? raw : 320;
  };

  createEffect(() => {
    const el = drawerRef();
    const w = getWidth();
    if (el) {
      el.style.width = `${w}px`;
      el.style.maxWidth = "45vw";
      el.style.minWidth = "260px";
    }
  });

  const isNearBottom = () => {
    if (!chatContainerRef) return true;
    const threshold = 80;
    return (
      chatContainerRef.scrollHeight -
        chatContainerRef.scrollTop -
        chatContainerRef.clientHeight <=
      threshold
    );
  };

  const handleChatScroll = () => {
    if (!chatContainerRef) return;
    setUserScrolledUp(!isNearBottom());
  };

  const scrollToBottom = (behavior: ScrollBehavior = "smooth", force = false) => {
    if (!chatContainerRef) return;
    if (force || !userScrolledUp() || isNearBottom()) {
      requestAnimationFrame(() => {
        if (messagesEndRef) {
          messagesEndRef.scrollIntoView({ behavior, block: "end" });
        } else if (chatContainerRef) {
          chatContainerRef.scrollTo({
            top: chatContainerRef.scrollHeight,
            behavior,
          });
        }
      });
    }
  };

  const focusChatInput = (delayMs = 50, alsoScroll = true) => {
    setTimeout(() => {
      if (alsoScroll) scrollToBottom("auto", true);
      chatInputRef?.focus();
    }, delayMs);
  };

  // Keep chat scrolled to bottom as messages and thinking indicators change
  createEffect(() => {
    options.messageCount();
    options.isThinking();
    if (!userScrolledUp()) {
      setTimeout(() => scrollToBottom("smooth"), 40);
      setTimeout(() => scrollToBottom("smooth"), 120);
    }
  });

  const detachResizeListeners = () => {
    if (activeMoveListener) {
      window.removeEventListener("mousemove", activeMoveListener);
      activeMoveListener = null;
    }
    if (activeUpListener) {
      window.removeEventListener("mouseup", activeUpListener);
      activeUpListener = null;
    }
    document.body.style.removeProperty("cursor");
    document.body.style.removeProperty("user-select");
  };

  const handleStartResize = (e: MouseEvent) => {
    e.preventDefault();
    detachResizeListeners();
    setIsResizing(true);
    const startX = e.clientX;
    const startWidth = getWidth();

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const delta = startX - moveEvent.clientX;
      const maxAllowed = Math.floor(window.innerWidth * 0.45);
      const minAllowed = Math.min(260, maxAllowed);
      const newWidth = Math.round(Math.max(minAllowed, Math.min(maxAllowed, startWidth + delta)));
      options.onWidthChange?.(newWidth);
    };

    const handleMouseUp = () => {
      setIsResizing(false);
      detachResizeListeners();
    };

    activeMoveListener = handleMouseMove;
    activeUpListener = handleMouseUp;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
  };

  const handleResizeKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      options.onWidthChange?.(Math.min(720, getWidth() + 16));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      options.onWidthChange?.(Math.max(260, getWidth() - 16));
    } else if (e.key === "Home" || e.key === "Enter") {
      e.preventDefault();
      options.onResetWidth?.();
    }
  };

  onCleanup(() => {
    detachResizeListeners();
  });

  return {
    userScrolledUp,
    setUserScrolledUp,
    isResizing,
    setDrawerRef,
    setChatInputRef: (el: HTMLTextAreaElement) => {
      chatInputRef = el;
    },
    setChatContainerRef: (el: HTMLDivElement) => {
      chatContainerRef = el;
    },
    setMessagesEndRef: (el: HTMLDivElement) => {
      messagesEndRef = el;
    },
    getWidth,
    handleChatScroll,
    scrollToBottom,
    focusChatInput,
    handleStartResize,
    handleResizeKeyDown,
  };
}

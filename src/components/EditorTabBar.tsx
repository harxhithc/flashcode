import { Component, For, Show, onMount, onCleanup, createSignal } from "solid-js";
import { Plus, X, FileCode, FolderX } from "lucide-solid";
import { OpenFileItem } from "./TopBar";

interface EditorTabBarProps {
  openFiles: OpenFileItem[];
  activeFileId?: string;
  activeFileName: string;
  onSelectTab: (file: OpenFileItem) => void;
  onCloseTab: (file: OpenFileItem) => void;
  onCloseSketch?: () => void;
  onCloseOtherTabs?: (file: OpenFileItem) => void;
  onNewFile: () => void;
}

export const EditorTabBar: Component<EditorTabBarProps> = (props) => {
  let scrollContainer!: HTMLDivElement;

  // Context menu state for right-clicking tabs
  const [contextMenu, setContextMenu] = createSignal<{
    x: number;
    y: number;
    file: OpenFileItem;
  } | null>(null);

  const handleWheel = (e: WheelEvent) => {
    if (scrollContainer && e.deltaY !== 0) {
      e.preventDefault();
      scrollContainer.scrollLeft += e.deltaY;
    }
  };

  const handleContextMenu = (e: MouseEvent, file: OpenFileItem) => {
    e.preventDefault();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      file,
    });
  };

  const closeContextMenu = () => {
    setContextMenu(null);
  };

  onMount(() => {
    if (scrollContainer) {
      scrollContainer.addEventListener("wheel", handleWheel, { passive: false });
    }
    window.addEventListener("click", closeContextMenu);
  });

  onCleanup(() => {
    if (scrollContainer) {
      scrollContainer.removeEventListener("wheel", handleWheel);
    }
    window.removeEventListener("click", closeContextMenu);
  });

  const getFileBadgeColor = (name: string) => {
    if (name.endsWith(".ino")) return "text-accent-text";
    if (name.endsWith(".h") || name.endsWith(".hpp")) return "text-[#A78BFA]";
    if (name.endsWith(".cpp") || name.endsWith(".c")) return "text-[#60A5FA]";
    return "text-text-muted";
  };

  return (
    <div class="h-9 shrink-0 flex-none bg-bg-surface border-b border-border-subtle flex items-stretch justify-between select-none z-20 font-sans text-xs overflow-hidden">
      {/* Scrollable Tabs Container (Flush VS Code layout) */}
      <div
        ref={scrollContainer}
        role="tablist"
        aria-label="Open editor tabs"
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          const tabs = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')
          );
          const idx = tabs.findIndex((t) => t === document.activeElement);
          if (idx === -1 || tabs.length === 0) return;
          e.preventDefault();
          const nextIdx =
            e.key === "ArrowRight"
              ? (idx + 1) % tabs.length
              : (idx - 1 + tabs.length) % tabs.length;
          tabs[nextIdx]?.focus();
        }}
        class="flex items-stretch overflow-x-auto overflow-y-hidden flex-1 min-w-0 h-full no-scrollbar [mask-image:linear-gradient(to_right,black_calc(100%-16px),transparent)]"
      >
        <For each={props.openFiles}>
          {(file) => {
            const isActive = () =>
              props.activeFileId ? file.id === props.activeFileId : file.name === props.activeFileName;

            return (
              <div
                onContextMenu={(e) => handleContextMenu(e, file)}
                class={`flex items-center gap-1 pr-2 h-full border-r transition-colors shrink-0 group focus-within:bg-bg-elevated ${
                  isActive()
                    ? "bg-bg-canvas border-r-border-subtle text-text-primary font-medium"
                    : "bg-bg-elevated border-r-border-subtle/70 text-text-muted hover:text-text-primary hover:bg-bg-elevated"
                }`}
                title={file.path || file.name}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive()}
                  onClick={() => props.onSelectTab(file)}
                  class="flex items-center gap-2 pl-3 pr-1 h-full cursor-pointer focus-visible:outline-none"
                >
                  {/* File Type Icon */}
                  <FileCode size={13} class={`${getFileBadgeColor(file.name)} shrink-0`} aria-hidden="true" />

                  {/* File Name */}
                  <span class="max-w-[150px] truncate font-mono text-xs leading-none">{file.name}</span>
                </button>

                {/* Dirty / Close Button (VS Code behavior) */}
                <div class="flex items-center justify-center w-4 h-4 shrink-0">
                  <Show
                    when={file.isDirty}
                    fallback={
                      <button
                        type="button"
                        onClick={() => props.onCloseTab(file)}
                        aria-label={`Close ${file.name}`}
                        class={`flex items-center justify-center w-4 h-4 rounded hover:bg-bg-hover hover:text-[#EF4444] transition-colors focus-visible:outline-none focus-visible:opacity-100 ${
                          isActive()
                            ? "text-text-muted opacity-70 hover:opacity-100"
                            : "text-text-muted opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                        }`}
                        title="Close Tab (Ctrl+W)"
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    }
                  >
                    <button
                      type="button"
                      onClick={() => props.onCloseTab(file)}
                      aria-label={`Close ${file.name} (unsaved changes)`}
                      class="relative flex items-center justify-center w-4 h-4 p-0.5 rounded hover:bg-bg-hover text-text-muted hover:text-[#EF4444] transition-colors group/close focus-visible:outline-none"
                      title="Unsaved changes — Click to close (Ctrl+W)"
                    >
                      <span class="w-2 h-2 rounded-full bg-accent block group-hover/close:hidden" />
                      <X size={12} class="hidden group-hover/close:block text-text-muted hover:text-[#EF4444]" aria-hidden="true" />
                    </button>
                  </Show>
                </div>
              </div>
            );
          }}
        </For>

        {/* New Tab Button */}
        <button
          onClick={props.onNewFile}
          class="flex items-center justify-center px-2.5 h-full text-text-muted hover:text-accent-text hover:bg-bg-elevated transition-colors shrink-0"
          title="New Sketch / Tab (Ctrl+N)"
        >
          <Plus size={13} />
        </button>
      </div>

      {/* Right: Quick Close Sketch Button */}
      <Show when={props.onCloseSketch && props.openFiles.length > 0}>
        <div class="flex items-center px-1.5 border-l border-border-subtle shrink-0 h-full bg-bg-surface">
          <button
            onClick={props.onCloseSketch}
            class="p-1.5 rounded text-text-muted hover:text-[#EF4444] hover:bg-bg-elevated transition-colors cursor-pointer"
            title="Close Sketch / Folder (Ctrl+Shift+W)"
            aria-label="Close Sketch"
          >
            <FolderX size={13} />
          </button>
        </div>
      </Show>

      {/* Tab Context Menu */}
      <Show when={contextMenu()}>
        {(menu) => (
          <div
            style={{
              position: "fixed",
              left: `${Math.min(menu().x, window.innerWidth - 180)}px`,
              top: `${Math.min(menu().y, window.innerHeight - 120)}px`,
            }}
            class="bg-bg-elevated border border-border-subtle rounded-lg shadow-2xl py-1 z-50 w-44 font-sans text-xs fc-popover-enter"
          >
            <button
              onClick={() => {
                props.onCloseTab(menu().file);
                closeContextMenu();
              }}
              class="w-full px-3 py-1.5 text-left text-text-primary hover:bg-bg-hover hover:text-[#EF4444] flex items-center justify-between"
            >
              <span>Close Tab</span>
              <span class="text-[10px] text-text-muted font-mono">Ctrl+W</span>
            </button>

            <Show when={props.onCloseOtherTabs && props.openFiles.length > 1}>
              <button
                onClick={() => {
                  props.onCloseOtherTabs?.(menu().file);
                  closeContextMenu();
                }}
                class="w-full px-3 py-1.5 text-left text-text-primary hover:bg-bg-hover flex items-center justify-between"
              >
                <span>Close Other Tabs</span>
              </button>
            </Show>

            <Show when={props.onCloseSketch}>
              <div class="my-1 border-t border-border-subtle" />
              <button
                onClick={() => {
                  props.onCloseSketch?.();
                  closeContextMenu();
                }}
                class="w-full px-3 py-1.5 text-left text-[#EF4444] hover:bg-bg-hover flex items-center justify-between font-medium"
              >
                <span>Close Sketch</span>
                <span class="text-[10px] text-text-muted font-mono">Ctrl+Shift+W</span>
              </button>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
};

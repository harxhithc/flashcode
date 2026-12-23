import { Component, JSX, Show } from "solid-js";
import { X } from "lucide-solid";

interface LeftDrawerShellProps {
  isOpen: boolean;
  title: string;
  icon: JSX.Element;
  headerActions?: JSX.Element;
  onClose: () => void;
  closeTitle?: string;
  children: JSX.Element;
}

export const LeftDrawerShell: Component<LeftDrawerShellProps> = (props) => {
  return (
    <Show when={props.isOpen}>
      <aside class="w-72 shrink-0 bg-bg-surface border-r border-border-subtle flex flex-col h-full overflow-hidden font-sans z-10">
        {/* Standard h-9 Header matching GitDrawer, FileExplorerDrawer, PinoutDrawer */}
        <div class="h-9 px-3 border-b border-border-subtle flex items-center justify-between shrink-0">
          <div class="flex items-center gap-2 min-w-0">
            {props.icon}
            <span class="text-[11px] font-semibold tracking-wider uppercase text-text-muted truncate">
              {props.title}
            </span>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            {props.headerActions}
            <button
              type="button"
              onClick={() => props.onClose()}
              title={props.closeTitle || `Close ${props.title}`}
              class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div class="flex-1 flex flex-col min-h-0 overflow-hidden">
          {props.children}
        </div>
      </aside>
    </Show>
  );
};

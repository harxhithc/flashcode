import { Component, Show } from "solid-js";
import { FileCode, Cpu, CircuitBoard, Library, Settings, Bot, GitBranch, Download } from "lucide-solid";

export type ActiveTab = "files" | "git" | "pinout" | "boards" | "libraries" | "ai" | "downloads" | "settings" | null;

interface SidebarProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  onOpenSettings?: () => void;
  gitChangedCount?: number;
  pinoutIssueCount?: number;
  downloadCount?: number;
  isAiOpen?: boolean;
}

export const Sidebar: Component<SidebarProps> = (props) => {
  const navItems = [
    { id: "files" as const, label: "Sketches & Files", icon: FileCode },
    { id: "git" as const, label: "Source Control", icon: GitBranch },
    { id: "pinout" as const, label: "Pinout & Conflicts", icon: CircuitBoard },
    { id: "boards" as const, label: "Boards Manager", icon: Cpu },
    { id: "libraries" as const, label: "Library Manager", icon: Library },
    { id: "ai" as const, label: "Flash Agent", icon: Bot },
    { id: "downloads" as const, label: "Downloads", icon: Download },
  ];

  return (
    <aside class="w-14 bg-bg-surface border-r border-border-subtle flex flex-col items-center py-3 justify-between select-none z-20">
      {/* Top Section */}
      <div class="flex flex-col items-center gap-3 w-full">
        {/* FlashCode Logo */}
        <div class="mb-2 flex items-center justify-center p-0.5 group cursor-pointer" title="FlashCode">
          <img
            src="/logo.png"
            alt="FlashCode"
            class="w-7 h-7 object-contain opacity-95 group-hover:opacity-100 transition-opacity drop-shadow-[0_1px_2px_rgba(0,0,0,0.3)]"
          />
        </div>

        {/* Navigation Buttons */}
        <div class="flex flex-col gap-1 w-full px-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = () =>
              item.id === "ai"
                ? Boolean(props.isAiOpen) || props.activeTab === "ai"
                : props.activeTab === item.id;
            return (
              <button
                onClick={() => props.onTabChange(item.id === "ai" ? "ai" : isActive() ? null : item.id)}
                title={item.label}
                class={`relative w-10 h-10 rounded-md flex items-center justify-center transition-colors duration-150 ease-out ${
                  isActive()
                    ? "bg-bg-hover text-accent-text shadow-sm"
                    : "text-text-muted hover:text-text-primary hover:bg-bg-elevated"
                }`}
              >
                <Icon size={19} />
                <Show when={item.id === "git" && (props.gitChangedCount ?? 0) > 0}>
                  <span class="absolute top-1 right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-accent text-accent-fg text-[9px] font-bold tabular-nums flex items-center justify-center leading-none">
                    {props.gitChangedCount! > 99 ? "99+" : props.gitChangedCount}
                  </span>
                </Show>
                <Show when={item.id === "pinout" && (props.pinoutIssueCount ?? 0) > 0}>
                  <span class="absolute top-1 right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-rose-500 text-white text-[9px] font-bold tabular-nums flex items-center justify-center leading-none">
                    {props.pinoutIssueCount! > 99 ? "99+" : props.pinoutIssueCount}
                  </span>
                </Show>
                <Show when={item.id === "downloads" && (props.downloadCount ?? 0) > 0}>
                  <span class="absolute top-1 right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-accent text-accent-fg text-[9px] font-bold tabular-nums flex items-center justify-center leading-none">
                    {props.downloadCount! > 99 ? "99+" : props.downloadCount}
                  </span>
                </Show>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Settings */}
      <div class="px-2 w-full">
        <button
          onClick={() => {
            if (props.onOpenSettings) {
              props.onOpenSettings();
            } else {
              props.onTabChange(props.activeTab === "settings" ? null : "settings");
            }
          }}
          title="Settings"
          class={`w-10 h-10 rounded-md flex items-center justify-center transition-colors duration-150 ease-out ${
            props.activeTab === "settings"
              ? "bg-bg-hover text-accent-text"
              : "text-text-muted hover:text-text-primary hover:bg-bg-elevated"
          }`}
        >
          <Settings size={19} />
        </button>
      </div>
    </aside>
  );
};

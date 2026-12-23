import { Component, For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { listenEvent } from "../services/ipc.ts";
import { Check, CheckCircle2, Cpu, Download, Link2, Loader2, Plus, RefreshCw, Search, X } from "lucide-solid";
import { LeftDrawerShell } from "./ui/LeftDrawerShell";
import { type BoardInfo, getDefaultBoards } from "../services/hardware";
import {
  type BoardCoreInfo,
  CORE_ECOSYSTEM_PRESETS,
  type CoreInstallProgressEvent,
  type ToolchainBootstrapEvent,
  cancelCoreInstall,
  installOrUpdateCore,
  listBoardCores,
  manageAdditionalBoardUrls,
} from "../services/cores";
import { type BoardFamily, detectBoardFamily } from "../services/fqbn.ts";
import { getErrorMessage, isTauri } from "../services/utils";

const BOARD_FAMILY_LABELS: Record<BoardFamily, string> = {
  esp32s3: "ESP32",
  esp32: "ESP32",
  esp8266: "ESP8266",
  rp2040: "RP2040",
  stm32: "STM32",
  uno: "Arduino",
  generic: "Other",
};

const DRAWER_SEARCH_INPUT_CLASS =
  "w-full pl-8 pr-2.5 py-1 text-xs rounded-md bg-bg-canvas border border-border-subtle hover:border-border-strong text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors";

export interface BoardsDrawerProps {
  isOpen: boolean;
  boards: BoardInfo[];
  selectedBoard: BoardInfo | null;
  onSelect: (board: BoardInfo) => void;
  onClose: () => void;
  onLog?: (message: string) => void;
  onBoardsUpdated?: (boards: BoardInfo[]) => void;
}

const POPULAR_CORE_ORDER = new Map<string, number>([
  ["arduino:avr", 0],
  ["esp32:esp32", 1],
  ["esp8266:esp8266", 2],
  ["rp2040:rp2040", 3],
  ["STMicroelectronics:stm32", 4],
  ["teensy:avr", 5],
  ["arduino:samd", 6],
  ["arduino:renesas_uno", 7],
]);

export const BoardsDrawer: Component<BoardsDrawerProps> = (props) => {
  const [activeTab, setActiveTab] = createSignal<"boards" | "cores">("boards");
  const [searchQuery, setSearchQuery] = createSignal("");
  const [selectedFamily, setSelectedFamily] = createSignal("All");
  const [allBoards, setAllBoards] = createSignal<BoardInfo[]>(props.boards || []);
  const [isLoadingBoards, setIsLoadingBoards] = createSignal(false);

  // Cores state
  const [cores, setCores] = createSignal<BoardCoreInfo[]>([]);
  const [urls, setUrls] = createSignal<string[]>([]);
  const [newUrlInput, setNewUrlInput] = createSignal("");
  const [coreQuery, setCoreQuery] = createSignal("");
  const [coreFilter, setCoreFilter] = createSignal<"all" | "installed">("all");
  const [showUrls, setShowUrls] = createSignal(false);
  const [isLoadingCores, setIsLoadingCores] = createSignal(false);
  const [installingId, setInstallingId] = createSignal<string | null>(null);
  const [progress, setProgress] = createSignal<CoreInstallProgressEvent | null>(null);
  const [bootstrapMsg, setBootstrapMsg] = createSignal<string | null>(null);
  const [coreError, setCoreError] = createSignal<string | null>(null);

  const families = ["All", "ESP32", "Arduino", "ESP8266", "RP2040", "STM32", "Other"];
  let unlisten: (() => void) | null = null;
  let unlistenBootstrap: (() => void) | null = null;

  const refreshBoards = async (force = false) => {
    setIsLoadingBoards(true);
    try {
      const list = await getDefaultBoards(force);
      setAllBoards(list);
      props.onBoardsUpdated?.(list);
    } catch (e) {
      console.error("Failed to load boards:", e);
    } finally {
      setIsLoadingBoards(false);
    }
  };

  const loadCores = async () => {
    setIsLoadingCores(true);
    setCoreError(null);
    try {
      const [coreList, urlList] = await Promise.all([
        listBoardCores(),
        manageAdditionalBoardUrls("list"),
      ]);
      setCores(coreList);
      setUrls(urlList);
    } catch (e) {
      setCoreError(getErrorMessage(e));
    } finally {
      setIsLoadingCores(false);
    }
  };

  onMount(async () => {
    if (isTauri()) {
      unlisten = await listenEvent<CoreInstallProgressEvent>("core-install-progress", (payload) => {
        if (payload) setProgress(payload);
      });
      unlistenBootstrap = await listenEvent<ToolchainBootstrapEvent>(
        "toolchain-bootstrap-progress",
        (payload) => {
          if (!payload) return;
          if (payload.stage === "installing-core") {
            setBootstrapMsg(payload.message);
          } else if (payload.stage === "ready") {
            setBootstrapMsg(null);
            void loadCores();
            void refreshBoards(true);
          } else if (payload.stage === "error") {
            setBootstrapMsg(null);
          }
        }
      );
    }
  });

  onCleanup(() => {
    if (unlisten) unlisten();
    if (unlistenBootstrap) unlistenBootstrap();
  });

  createEffect(() => {
    const incoming = props.boards;
    if (incoming && incoming.length > 0) {
      setAllBoards(incoming);
    }
  });

  createEffect(() => {
    if (props.isOpen) {
      untrack(() => {
        void refreshBoards();
        if (cores().length === 0) {
          void loadCores();
        }
      });
    }
  });

  const filteredBoards = createMemo(() => {
    const q = searchQuery().trim().toLowerCase();
    const fam = selectedFamily();
    return allBoards().filter((b) => {
      if (fam !== "All") {
        const fqbn = (b.fqbn || "").toLowerCase();
        const detected = detectBoardFamily(`${fqbn} ${b.name || ""}`);
        const bFam = b.family || (detected === "generic" && fqbn.startsWith("arduino:") ? "Arduino" : BOARD_FAMILY_LABELS[detected]);
        if (bFam.toLowerCase() !== fam.toLowerCase()) return false;
      }
      if (!q) return true;
      return (
        b.name.toLowerCase().includes(q) ||
        b.fqbn.toLowerCase().includes(q) ||
        (b.architecture || "").toLowerCase().includes(q)
      );
    });
  });

  const filteredCores = createMemo(() => {
    const q = coreQuery().trim().toLowerCase();
    const mode = coreFilter();
    const list = cores().filter((c) => {
      if (mode === "installed" && !c.isInstalled) return false;
      if (!q) return true;
      return (
        c.id.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        (c.maintainer || "").toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      const pa = POPULAR_CORE_ORDER.get(a.id) ?? 999;
      const pb = POPULAR_CORE_ORDER.get(b.id) ?? 999;
      if (pa !== pb) return pa - pb;
      if (a.isInstalled !== b.isInstalled) return a.isInstalled ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  });

  const handleInstallCore = async (platformId: string, allowUpgrade = false) => {
    if (installingId()) return;
    setInstallingId(platformId);
    setCoreError(null);
    setProgress({ platformId, stage: "preparing", message: `Installing ${platformId}...`, progressPct: 0 });
    props.onLog?.(`[Core Manager] Installing '${platformId}'...`);
    try {
      const preset = CORE_ECOSYSTEM_PRESETS.find((p) => p.id === platformId);
      if (preset?.indexUrl && !urls().includes(preset.indexUrl)) {
        const updated = await manageAdditionalBoardUrls("add", preset.indexUrl);
        setUrls(updated);
      }
      await installOrUpdateCore(platformId, undefined, undefined, undefined, allowUpgrade);
      props.onLog?.(`[Core Manager] Installed '${platformId}'.`);
      await Promise.all([loadCores(), refreshBoards(true)]);
    } catch (e) {
      const msg = getErrorMessage(e);
      setCoreError(msg);
      props.onLog?.(`[Core Manager Error] ${msg}`);
    } finally {
      setInstallingId(null);
    }
  };

  const handleAddUrl = async (e: Event) => {
    e.preventDefault();
    const trimmed = newUrlInput().trim();
    if (!trimmed) return;
    try {
      const updated = await manageAdditionalBoardUrls("add", trimmed);
      setUrls(updated);
      setNewUrlInput("");
      await loadCores();
    } catch (err) {
      setCoreError(getErrorMessage(err));
    }
  };

  return (
    <LeftDrawerShell
      isOpen={props.isOpen}
      title="Boards Manager"
      icon={<Cpu size={14} class="text-accent-text shrink-0" />}
      onClose={props.onClose}
      headerActions={
        <button
          type="button"
          onClick={() => (activeTab() === "boards" ? void refreshBoards(true) : void loadCores())}
          title="Refresh"
          class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer"
        >
          <RefreshCw size={13} class={isLoadingBoards() || isLoadingCores() ? "animate-spin text-accent-text" : ""} />
        </button>
      }
    >
      {/* Mode Switcher */}
      <div class="p-2 border-b border-border-subtle space-y-2 shrink-0">
        <div class="grid grid-cols-2 gap-1 bg-bg-canvas p-0.5 rounded border border-border-subtle">
          <button
            type="button"
            onClick={() => setActiveTab("boards")}
            class={`py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
              activeTab() === "boards" ? "bg-bg-hover text-text-primary" : "text-text-muted hover:text-text-muted"
            }`}
          >
            Boards ({allBoards().length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("cores")}
            class={`py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
              activeTab() === "cores" ? "bg-bg-hover text-accent-text" : "text-text-muted hover:text-text-muted"
            }`}
          >
            Cores ({cores().filter((c) => c.isInstalled).length})
          </button>
        </div>

        <Show
          when={activeTab() === "boards"}
          fallback={
            <div class="space-y-1.5">
              <div class="relative">
                <Search size={13} class="text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={coreQuery()}
                  onInput={(e) => setCoreQuery(e.currentTarget.value)}
                  placeholder="Search cores (esp32, rp2040)..."
                  class={DRAWER_SEARCH_INPUT_CLASS}
                />
              </div>
              <div class="flex items-center justify-between gap-1 text-[11px]">
                <div class="flex items-center gap-1 bg-bg-canvas p-0.5 rounded border border-border-subtle">
                  <button
                    type="button"
                    onClick={() => setCoreFilter("all")}
                    class={`px-2 py-0.5 rounded cursor-pointer ${
                      coreFilter() === "all" ? "bg-bg-hover text-text-primary" : "text-text-muted"
                    }`}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    onClick={() => setCoreFilter("installed")}
                    class={`px-2 py-0.5 rounded cursor-pointer ${
                      coreFilter() === "installed" ? "bg-bg-hover text-emerald-400" : "text-text-muted"
                    }`}
                  >
                    Installed
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setShowUrls(!showUrls())}
                  class="px-2 py-1 rounded bg-bg-elevated hover:bg-bg-hover text-text-muted border border-border-subtle flex items-center gap-1 cursor-pointer"
                >
                  <Link2 size={11} />
                  <span>URLs ({urls().length})</span>
                </button>
              </div>
            </div>
          }
        >
          <div class="space-y-1.5">
            <div class="relative">
              <Search size={13} class="text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery()}
                onInput={(e) => setSearchQuery(e.currentTarget.value)}
                placeholder="Search boards or FQBN..."
                class={DRAWER_SEARCH_INPUT_CLASS}
              />
            </div>
            <div class="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5 pr-4 [mask-image:linear-gradient(to_right,black_calc(100%-16px),transparent)]">
              <For each={families}>
                {(fam) => (
                  <button
                    type="button"
                    onClick={() => setSelectedFamily(fam)}
                    class={`px-2 py-0.5 rounded text-[11px] whitespace-nowrap transition-colors cursor-pointer ${
                      selectedFamily() === fam
                        ? "bg-bg-hover text-accent-text font-medium"
                        : "text-text-muted hover:text-text-primary hover:bg-bg-elevated"
                    }`}
                  >
                    {fam}
                  </button>
                )}
              </For>
            </div>
          </div>
        </Show>
      </div>

      {/* Collapsible Additional Board URLs */}
      <Show when={activeTab() === "cores" && showUrls()}>
        <div class="p-2 border-b border-border-subtle bg-bg-canvas space-y-1.5 shrink-0">
          <form onSubmit={handleAddUrl} class="flex items-center gap-1">
            <input
              type="url"
              value={newUrlInput()}
              onInput={(e) => setNewUrlInput(e.currentTarget.value)}
              placeholder="https://.../package_index.json"
              class="flex-1 px-2 py-1 rounded-md bg-bg-surface border border-border-subtle hover:border-border-strong text-[11px] font-mono text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
            />
            <button
              type="submit"
              class="p-1.5 rounded bg-accent text-accent-fg hover:bg-accent-hover cursor-pointer"
              title="Add Board Manager URL"
            >
              <Plus size={12} />
            </button>
          </form>
          <div class="max-h-24 overflow-y-auto space-y-1">
            <For each={urls()}>
              {(u) => (
                <div class="flex items-center justify-between gap-1.5 text-[10px] font-mono text-text-muted bg-bg-surface px-2 py-1 rounded border border-border-subtle">
                  <span class="truncate">{u}</span>
                  <button
                    type="button"
                    onClick={() => void manageAdditionalBoardUrls("remove", u).then(setUrls)}
                    class="text-text-muted hover:text-rose-400 cursor-pointer shrink-0"
                  >
                    <X size={11} />
                  </button>
                </div>
              )}
            </For>
          </div>
        </div>
      </Show>

      {/* Core Install Progress / Error */}
      <Show when={bootstrapMsg() && !installingId()}>
        <div class="px-3 py-1.5 border-b border-border-subtle bg-bg-elevated text-[11px] text-text-secondary flex items-center gap-1.5 shrink-0">
          <Loader2 size={12} class="animate-spin shrink-0" />
          <span class="truncate">{bootstrapMsg()}</span>
        </div>
      </Show>
      <Show when={installingId() && progress()}>
        <div class="px-3 py-1.5 border-b border-border-subtle bg-bg-elevated text-[11px] text-text-secondary flex items-center justify-between gap-2 shrink-0">
          <span class="truncate flex items-center gap-1.5">
            <Loader2 size={12} class="animate-spin shrink-0" />
            {progress()!.message}
          </span>
          <button
            type="button"
            onClick={() => void cancelCoreInstall()}
            class="text-[10px] px-1.5 py-0.5 rounded bg-bg-hover text-text-primary hover:bg-danger/80 hover:text-danger-fg cursor-pointer shrink-0 transition-colors"
          >
            Cancel
          </button>
        </div>
      </Show>
      <Show when={coreError()}>
        <div class="px-3 py-1.5 border-b border-border-subtle bg-bg-elevated text-[11px] text-danger-text flex items-center justify-between gap-2 shrink-0">
          <span class="truncate">{coreError()}</span>
          <button type="button" onClick={() => setCoreError(null)} class="cursor-pointer shrink-0">
            <X size={12} />
          </button>
        </div>
      </Show>

      {/* List */}
      <div class="flex-1 overflow-y-auto overscroll-contain divide-y divide-[#1F1F23]">
        <Show
          when={activeTab() === "boards"}
          fallback={
            <Show
              when={filteredCores().length > 0}
              fallback={<div class="px-3 py-8 text-center text-xs text-text-muted">No board cores found.</div>}
            >
              <For each={filteredCores()}>
                {(core) => {
                  const isBusy = () => installingId() === core.id;
                  return (
                    <div class="px-3 py-2 space-y-1.5 hover:bg-bg-elevated transition-colors">
                      <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0">
                          <div class="text-xs font-medium text-text-primary truncate" title={core.name}>{core.name}</div>
                          <div
                            class="text-[10px] font-mono text-text-muted truncate"
                            title={`${core.id} · ${core.installedVersion || core.latestVersion || ""}`}
                          >
                            {core.id} · {core.installedVersion || core.latestVersion || ""}
                          </div>
                        </div>
                        <Show
                          when={core.isInstalled}
                          fallback={
                            <button
                              type="button"
                              disabled={Boolean(installingId())}
                              onClick={() => void handleInstallCore(core.id)}
                              class="px-2 py-1 rounded text-[11px] font-medium bg-bg-hover hover:bg-border-strong text-text-primary flex items-center gap-1 cursor-pointer disabled:opacity-40 shrink-0 transition-colors"
                            >
                              <Download size={11} />
                              <span>{isBusy() ? "..." : "Install"}</span>
                            </button>
                          }
                        >
                          <span class="text-[10px] font-medium text-text-muted flex items-center gap-1 shrink-0">
                            <CheckCircle2 size={10} />
                            Installed
                          </span>
                        </Show>
                      </div>
                    </div>
                  );
                }}
              </For>
            </Show>
          }
        >
          <Show
            when={filteredBoards().length > 0}
            fallback={<div class="px-3 py-8 text-center text-xs text-text-muted">No matching boards.</div>}
          >
            <For each={filteredBoards()}>
              {(board) => {
                const isSelected = () => props.selectedBoard?.fqbn === board.fqbn;
                return (
                  <button
                    type="button"
                    onClick={() => {
                      props.onSelect(board);
                      props.onLog?.(`[Board] Selected target board: ${board.name} (${board.fqbn})`);
                    }}
                    class={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      isSelected() ? "bg-accent-tint" : "hover:bg-bg-elevated"
                    }`}
                    title={board.fqbn}
                  >
                    <div class="min-w-0">
                      <div class={`text-xs truncate ${isSelected() ? "text-accent-text font-medium" : "text-text-primary"}`}>
                        {board.name}
                      </div>
                      <div class="text-[10px] font-mono text-text-muted truncate">{board.fqbn}</div>
                    </div>
                    <Show when={isSelected()}>
                      <Check size={14} class="text-accent-text shrink-0" />
                    </Show>
                  </button>
                );
              }}
            </For>
          </Show>
        </Show>
      </div>
    </LeftDrawerShell>
  );
};

export default BoardsDrawer;

import { Component, For, Show } from "solid-js";
import { Download, Loader2, Trash2 } from "lucide-solid";
import type { ArduinoLibrary } from "../../services/libraries";
import { normalizeVersionKey, resolveMatchingVersion } from "./useLibraryBrowser";

export interface LibraryBrowseTabProps {
  libraries: ArduinoLibrary[];
  isLoading: boolean;
  isLoadingMore: boolean;
  hasMore: boolean;
  catalogAvailable: boolean;
  searchQuery: string;
  selectedCategory: string;
  filterInstalledOnly: boolean;
  busyLibName: string | null;
  selectedVersions: Record<string, string>;
  onSelectVersion: (libName: string, version: string) => void;
  onInstall: (lib: ArduinoLibrary) => void;
  onUninstall: (lib: ArduinoLibrary) => void;
  onRetry: () => void;
  onClearFilters: () => void;
  onLoadMore: () => void;
}

export const LibraryBrowseTab: Component<LibraryBrowseTabProps> = (props) => (
  <Show
    when={props.libraries.length > 0}
    fallback={
      <div class="px-4 py-8 text-center text-xs text-text-muted space-y-2.5">
        <Show
          when={!props.isLoading}
          fallback={
            <div class="flex flex-col items-center gap-2">
              <Loader2 size={16} class="animate-spin text-accent-text" />
              <span>Loading library catalog…</span>
            </div>
          }
        >
          <p class="leading-relaxed">
            {!props.catalogAvailable && !props.filterInstalledOnly
              ? "Library catalog index is not available yet. Click Retry to download or reload the index."
              : props.searchQuery.trim() ||
                  props.selectedCategory !== "All" ||
                  props.filterInstalledOnly
                ? "No matching libraries found."
                : "Library catalog is currently unavailable."}
          </p>
          <div class="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={props.onRetry}
              class="px-2.5 py-1 rounded-md bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-text-primary text-[11px] font-medium transition-colors cursor-pointer"
            >
              Retry
            </button>
            <Show
              when={
                props.searchQuery.trim() ||
                props.selectedCategory !== "All" ||
                props.filterInstalledOnly
              }
            >
              <button
                type="button"
                onClick={props.onClearFilters}
                class="px-2.5 py-1 rounded-md bg-bg-elevated hover:bg-bg-hover border border-border-subtle text-text-muted hover:text-text-primary text-[11px] transition-colors cursor-pointer"
              >
                Clear filters
              </button>
            </Show>
          </div>
        </Show>
      </div>
    }
  >
    <div class="divide-y divide-[#1F1F23]">
      <For each={props.libraries}>
        {(lib) => {
          const isBusy = () => props.busyLibName === lib.name;
          const baseVersions = () =>
            lib.available_versions && lib.available_versions.length > 0
              ? lib.available_versions
              : lib.latest_version
                ? [lib.latest_version]
                : [];
          const matchedInstalled = () =>
            lib.is_installed && lib.installed_version
              ? resolveMatchingVersion(lib.installed_version, baseVersions())
              : null;
          const versions = () => {
            const base = baseVersions();
            if (lib.is_installed && lib.installed_version && !matchedInstalled()) {
              return [lib.installed_version, ...base];
            }
            return base;
          };
          const chosenVersion = () => {
            const list = versions();
            const explicit = props.selectedVersions[lib.name];
            if (explicit && list.includes(explicit)) return explicit;
            if (lib.is_installed && lib.installed_version) {
              return matchedInstalled() || lib.installed_version;
            }
            return resolveMatchingVersion(lib.latest_version, list) || list[0] || "";
          };
          const canSwitchInstalled = () =>
            lib.is_installed &&
            Boolean(chosenVersion()) &&
            normalizeVersionKey(chosenVersion()) !== normalizeVersionKey(lib.installed_version);

          return (
            <div class="px-3 py-2 space-y-1.5 hover:bg-bg-elevated transition-colors">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <div class="text-xs font-medium text-text-primary truncate" title={lib.name}>
                    {lib.name}
                  </div>
                  <div
                    class="text-[10px] text-text-muted truncate"
                    title={`${lib.author || "Arduino"}${
                      lib.is_installed && lib.installed_version
                        ? ` · v${lib.installed_version} installed`
                        : ""
                    }`}
                  >
                    {lib.author || "Arduino"}
                    <Show when={lib.is_installed && lib.installed_version}>
                      <span> · v{lib.installed_version} installed</span>
                    </Show>
                  </div>
                </div>
                <Show
                  when={lib.is_installed}
                  fallback={
                    <button
                      type="button"
                      disabled={Boolean(props.busyLibName)}
                      onClick={() => props.onInstall(lib)}
                      class="px-2 py-1 rounded text-[11px] font-medium bg-bg-hover hover:bg-border-strong text-text-primary flex items-center gap-1 cursor-pointer disabled:opacity-40 shrink-0 transition-colors"
                    >
                      {isBusy() ? <Loader2 size={11} class="animate-spin" /> : <Download size={11} />}
                      <span>Install</span>
                    </button>
                  }
                >
                  <div class="flex items-center gap-1 shrink-0">
                    <Show when={canSwitchInstalled()}>
                      <button
                        type="button"
                        disabled={Boolean(props.busyLibName)}
                        onClick={() => props.onInstall(lib)}
                        class="px-2 py-0.5 rounded text-[10px] font-medium bg-bg-hover hover:bg-border-strong text-text-primary cursor-pointer disabled:opacity-40 transition-colors"
                        title={`Switch to v${chosenVersion()}`}
                      >
                        {isBusy() ? "..." : "Install"}
                      </button>
                    </Show>
                    <button
                      type="button"
                      disabled={Boolean(props.busyLibName)}
                      onClick={() => props.onUninstall(lib)}
                      title="Uninstall library"
                      class="p-1 rounded text-text-muted hover:text-danger-text hover:bg-bg-hover transition-colors cursor-pointer shrink-0"
                    >
                      {isBusy() ? <Loader2 size={12} class="animate-spin" /> : <Trash2 size={12} />}
                    </button>
                  </div>
                </Show>
              </div>
              <Show when={lib.sentence}>
                <p class="text-[10px] text-text-muted line-clamp-2 leading-snug">{lib.sentence}</p>
              </Show>
              <Show when={versions().length > 0}>
                <div class="flex items-center justify-between gap-2 pt-0.5">
                  <span class="text-[10px] text-text-muted">Version</span>
                  <Show
                    when={versions().length > 1}
                    fallback={
                      <span class="text-[10px] font-mono text-text-muted">v{chosenVersion()}</span>
                    }
                  >
                    <select
                      value={chosenVersion()}
                      disabled={Boolean(props.busyLibName)}
                      onChange={(e) => props.onSelectVersion(lib.name, e.currentTarget.value)}
                      aria-label={`Select version for ${lib.name}`}
                      class="px-1.5 py-0.5 rounded bg-bg-canvas border border-border-subtle text-[10px] font-mono text-text-muted focus-visible:outline-none focus:border-accent cursor-pointer max-w-[130px]"
                    >
                      <For each={versions()}>
                        {(v) => (
                          <option value={v} selected={v === chosenVersion()}>
                            v{v}
                            {v === lib.latest_version ? " (latest)" : ""}
                          </option>
                        )}
                      </For>
                    </select>
                  </Show>
                </div>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
    <Show when={props.hasMore}>
      <div class="p-2 border-t border-border-subtle">
        <button
          type="button"
          disabled={props.isLoadingMore}
          onClick={props.onLoadMore}
          class="w-full py-1.5 rounded text-xs bg-bg-elevated hover:bg-bg-hover text-text-muted hover:text-text-primary border border-border-subtle transition-colors cursor-pointer"
        >
          {props.isLoadingMore ? "Loading..." : "Load More"}
        </button>
      </div>
    </Show>
  </Show>
);

import { Component, For, Show } from "solid-js";
import { ChevronDown, Library, RefreshCw, Search, X } from "lucide-solid";
import { LeftDrawerShell } from "./ui/LeftDrawerShell";
import { LIBRARY_CATEGORIES, useLibraryBrowser } from "./library/useLibraryBrowser";
import { LibraryBrowseTab } from "./library/LibraryBrowseTab";
import { LibraryManualTab } from "./library/LibraryManualTab";

export interface LibraryManagerDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onLog?: ((message: string) => void) | undefined;
  initialQuery?: string | undefined;
  onLibraryChanged?: (() => void) | undefined;
}

export const LibraryManagerDrawer: Component<LibraryManagerDrawerProps> = (props) => {
  const browser = useLibraryBrowser({
    isOpen: () => props.isOpen,
    initialQuery: () => props.initialQuery,
    onLog: () => props.onLog,
    onLibraryChanged: () => props.onLibraryChanged,
  });

  return (
    <LeftDrawerShell
      isOpen={props.isOpen}
      title="Library Manager"
      icon={<Library size={14} class="text-accent-text shrink-0" />}
      onClose={props.onClose}
      headerActions={
        <button
          type="button"
          disabled={browser.isLoading()}
          onClick={() => {
            void browser.refreshInstalled();
            void browser.doSearch(
              browser.searchQuery(),
              browser.selectedCategory(),
              browser.filterInstalledOnly(),
              true
            );
          }}
          title="Refresh library index"
          class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer disabled:opacity-40"
        >
          <RefreshCw size={13} class={browser.isLoading() ? "animate-spin text-accent-text" : ""} />
        </button>
      }
    >
      <div class="p-2 border-b border-border-subtle space-y-2 shrink-0">
        <div class="grid grid-cols-2 gap-1 bg-bg-canvas p-0.5 rounded border border-border-subtle">
          <button
            type="button"
            onClick={() => browser.setActiveTab("browse")}
            class={`py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
              browser.activeTab() === "browse"
                ? "bg-bg-hover text-accent-text"
                : "text-text-muted hover:text-text-muted"
            }`}
          >
            Catalog ({browser.isLoading() && browser.totalCount() === 0 ? "…" : browser.totalCount()})
          </button>
          <button
            type="button"
            onClick={() => browser.setActiveTab("manual")}
            class={`py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
              browser.activeTab() === "manual"
                ? "bg-bg-hover text-accent-text"
                : "text-text-muted hover:text-text-muted"
            }`}
          >
            ZIP / Git
          </button>
        </div>

        <Show when={browser.activeTab() === "browse"}>
          <div class="space-y-1.5">
            <div class="relative">
              <Search
                size={13}
                class="text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                type="text"
                value={browser.searchQuery()}
                onInput={(e) => {
                  browser.setSearchQuery(e.currentTarget.value);
                  browser.triggerDebouncedSearch();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    browser.clearDebounce();
                    void browser.doSearch(
                      browser.searchQuery(),
                      browser.selectedCategory(),
                      browser.filterInstalledOnly()
                    );
                  }
                }}
                placeholder="Search libraries..."
                class="w-full pl-8 pr-2.5 py-1 text-xs rounded-md bg-bg-canvas border border-border-subtle hover:border-border-strong text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
              />
            </div>
            <div class="flex items-center gap-1.5">
              <div class="relative flex-1 min-w-0">
                <select
                  value={browser.selectedCategory()}
                  onChange={(e) => {
                    browser.setSelectedCategory(e.currentTarget.value);
                    void browser.doSearch(
                      browser.searchQuery(),
                      e.currentTarget.value,
                      browser.filterInstalledOnly()
                    );
                  }}
                  class="w-full h-7 appearance-none pl-2.5 pr-7 rounded bg-bg-canvas border border-border-subtle text-[11px] text-text-primary focus-visible:outline-none focus:border-accent cursor-pointer"
                >
                  <For each={LIBRARY_CATEGORIES}>{(c) => <option value={c}>{c}</option>}</For>
                </select>
                <ChevronDown
                  size={12}
                  class="text-text-muted absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  const next = !browser.filterInstalledOnly();
                  browser.setFilterInstalledOnly(next);
                  void browser.doSearch(browser.searchQuery(), browser.selectedCategory(), next);
                }}
                class={`h-7 px-2.5 rounded text-[11px] border flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                  browser.filterInstalledOnly()
                    ? "bg-bg-hover border-border-strong text-text-primary"
                    : "bg-bg-canvas border-border-subtle text-text-muted hover:text-text-primary"
                }`}
              >
                Installed ({browser.installedLibraries().length})
              </button>
            </div>
          </div>
        </Show>
      </div>

      <Show when={browser.statusNotice()}>
        <div
          class={`px-3 py-1.5 text-[11px] flex items-start justify-between gap-2 border-b border-border-subtle bg-bg-elevated shrink-0 ${
            browser.statusNotice()!.type === "success" ? "text-success-text" : "text-danger-text"
          }`}
          title={browser.statusNotice()!.text}
        >
          <span class="break-words min-w-0 leading-snug">{browser.statusNotice()!.text}</span>
          <button
            type="button"
            onClick={() => browser.setStatusNotice(null)}
            class="cursor-pointer shrink-0 mt-0.5"
          >
            <X size={12} />
          </button>
        </div>
      </Show>

      <div class="flex-1 overflow-y-auto overscroll-contain">
        <Show
          when={browser.activeTab() === "browse"}
          fallback={
            <LibraryManualTab
              manualName={browser.manualName()}
              onManualNameChange={browser.setManualName}
              manualZipPath={browser.manualZipPath()}
              onManualZipPathChange={browser.setManualZipPath}
              manualGitUrl={browser.manualGitUrl()}
              onManualGitUrlChange={browser.setManualGitUrl}
              isManualBusy={browser.isManualBusy()}
              onSubmit={(kind, e) => void browser.handleManualAction(kind, e)}
            />
          }
        >
          <LibraryBrowseTab
            libraries={browser.libraries()}
            isLoading={browser.isLoading()}
            isLoadingMore={browser.isLoadingMore()}
            hasMore={browser.hasMore()}
            catalogAvailable={browser.catalogAvailable()}
            searchQuery={browser.searchQuery()}
            selectedCategory={browser.selectedCategory()}
            filterInstalledOnly={browser.filterInstalledOnly()}
            busyLibName={browser.busyLibName()}
            selectedVersions={browser.selectedVersions()}
            onSelectVersion={(libName, ver) =>
              browser.setSelectedVersions((prev) => ({ ...prev, [libName]: ver }))
            }
            onInstall={(lib) => void browser.handleInstall(lib)}
            onUninstall={(lib) => void browser.handleUninstall(lib)}
            onRetry={() =>
              void browser.doSearch(
                browser.searchQuery(),
                browser.selectedCategory(),
                browser.filterInstalledOnly(),
                true
              )
            }
            onClearFilters={() => {
              browser.setSearchQuery("");
              browser.setSelectedCategory("All");
              browser.setFilterInstalledOnly(false);
              void browser.doSearch("", "All", false);
            }}
            onLoadMore={() =>
              void browser.doSearch(
                browser.searchQuery(),
                browser.selectedCategory(),
                browser.filterInstalledOnly(),
                false,
                true
              )
            }
          />
        </Show>
      </div>
    </LeftDrawerShell>
  );
};

export default LibraryManagerDrawer;

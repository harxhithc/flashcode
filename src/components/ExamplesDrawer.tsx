import { Component, createSignal, createEffect, For, Show, untrack } from "solid-js";
import { BookOpen, X, RefreshCw, ChevronDown, ChevronRight, Search } from "lucide-solid";
import { type ExampleGroup, type ExampleItem, getExamples } from "../services/fs";
import { ExamplesAccordionSkeleton } from "./ui/Skeletons";

interface ExamplesSectionProps {
  isExpanded: boolean;
  onToggleExpanded: () => void;
  onOpenExample: (filePath: string, fileName: string) => void;
  activeFilePath?: string | undefined;
}

export const ExamplesSection: Component<ExamplesSectionProps> = (props) => {
  const [groups, setGroups] = createSignal<ExampleGroup[]>([]);
  const [totalCount, setTotalCount] = createSignal<number>(0);
  const [isLoading, setIsLoading] = createSignal<boolean>(false);
  const [searchQuery, setSearchQuery] = createSignal<string>("");
  const [hasLoaded, setHasLoaded] = createSignal<boolean>(false);

  const [expandedGroups, setExpandedGroups] = createSignal<Set<string>>(
    new Set(["builtin", "core-esp32-esp32", "libraries"])
  );
  const [expandedCategories, setExpandedCategories] = createSignal<Set<string>>(
    new Set(["builtin:01.Basics"])
  );

  const fetchExampleSketches = async () => {
    setIsLoading(true);
    try {
      const res = await getExamples();
      if (res.success && res.groups) {
        setGroups(res.groups);
        setTotalCount(res.total);
        setHasLoaded(true);
      }
    } catch (e) {
      console.error("Failed to load examples", e);
    } finally {
      setIsLoading(false);
    }
  };

  createEffect(() => {
    if (props.isExpanded && untrack(() => !hasLoaded() && !isLoading())) {
      void fetchExampleSketches();
    }
  });

  const toggleGroup = (groupId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const toggleCategory = (key: string) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const isSearching = () => searchQuery().trim().length > 0;

  const filteredItems = () => {
    const q = searchQuery().trim().toLowerCase();
    if (!q) return [];
    const matches: (ExampleItem & { groupTitle: string })[] = [];
    for (const group of groups()) {
      for (const cat of group.categories) {
        for (const ex of cat.examples) {
          if (
            ex.name.toLowerCase().includes(q) ||
            ex.category.toLowerCase().includes(q) ||
            group.title.toLowerCase().includes(q)
          ) {
            matches.push({ ...ex, groupTitle: group.title });
          }
        }
      }
    }
    return matches;
  };

  const handleItemClick = (ex: ExampleItem) => {
    props.onOpenExample(ex.inoPath, `${ex.name}.ino`);
  };

  return (
    <div class="pt-2 border-t border-border-subtle">
      <div
        onClick={props.onToggleExpanded}
        class="px-2 py-1 text-[10px] uppercase tracking-wider text-text-muted font-semibold flex items-center justify-between cursor-pointer hover:text-text-primary"
      >
        <span class="flex items-center gap-1">
          <Show when={!props.isExpanded} fallback={<ChevronDown size={11} />}>
            <ChevronRight size={11} />
          </Show>
          <BookOpen size={10} />
          <span>Examples{totalCount() > 0 ? ` (${totalCount()})` : ""}</span>
        </span>
        <Show when={props.isExpanded}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void fetchExampleSketches();
            }}
            class="p-0.5 rounded text-text-muted hover:text-text-primary transition-colors cursor-pointer"
            title="Refresh Examples"
          >
            <RefreshCw size={10} class={isLoading() ? "animate-spin text-accent-text" : ""} />
          </button>
        </Show>
      </div>

      <Show when={props.isExpanded}>
        <div class="mt-1.5 space-y-1.5">
          <div class="relative flex items-center px-1">
            <Search size={12} class="absolute left-3 text-text-muted pointer-events-none" />
            <input
              type="text"
              placeholder="Search examples..."
              value={searchQuery()}
              onInput={(e) => setSearchQuery(e.currentTarget.value)}
              class="w-full bg-bg-canvas border border-border-subtle hover:border-border-strong focus:border-accent focus:outline-none rounded-md pl-7 pr-6 py-1 text-xs text-text-primary placeholder:text-text-placeholder transition-colors"
            />
            <Show when={searchQuery().length > 0}>
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                class="absolute right-2.5 text-text-muted hover:text-text-primary transition-colors p-0.5"
                title="Clear search"
              >
                <X size={11} />
              </button>
            </Show>
          </div>

          <div class="space-y-1">
            <Show
              when={!isSearching()}
              fallback={
                <div class="space-y-0.5">
                  <div class="px-2 py-0.5 text-[10px] text-text-muted uppercase tracking-wider font-semibold">
                    {filteredItems().length} {filteredItems().length === 1 ? "match" : "matches"}
                  </div>
                  <Show
                    when={filteredItems().length > 0}
                    fallback={
                      <div class="px-2.5 py-2 text-center text-text-muted text-[11px]">
                        No examples match "{searchQuery()}".
                      </div>
                    }
                  >
                    <For each={filteredItems()}>
                      {(item) => {
                        const isActive = () => props.activeFilePath === item.inoPath;
                        return (
                          <button
                            type="button"
                            onClick={() => handleItemClick(item)}
                            class={`w-full text-left px-2.5 py-1.5 rounded cursor-pointer transition-colors flex items-center justify-between text-xs focus-visible:outline-none ${
                              isActive()
                                ? "bg-bg-hover text-accent-text font-medium"
                                : "text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                            }`}
                          >
                            <span class="truncate font-mono text-[11px]">{item.name}</span>
                            <span class="text-[10px] text-text-muted ml-2 truncate max-w-[90px]">
                              {item.category}
                            </span>
                          </button>
                        );
                      }}
                    </For>
                  </Show>
                </div>
              }
            >
              <Show
                when={!isLoading() || groups().length > 0}
                fallback={<ExamplesAccordionSkeleton count={4} />}
              >
                <For each={groups()}>
                  {(group) => {
                    const isGroupOpen = () => expandedGroups().has(group.id);
                    return (
                      <div class="space-y-0.5">
                        <button
                          type="button"
                          onClick={() => toggleGroup(group.id)}
                          class="w-full px-2 py-1 rounded flex items-center justify-between hover:bg-bg-elevated text-text-primary text-[11px] font-medium transition-colors cursor-pointer"
                        >
                          <div class="flex items-center gap-1.5 truncate">
                            <Show
                              when={isGroupOpen()}
                              fallback={<ChevronRight size={11} class="text-text-muted shrink-0" />}
                            >
                              <ChevronDown size={11} class="text-accent-text shrink-0" />
                            </Show>
                            <span class="truncate">{group.title}</span>
                          </div>
                          <span class="text-[10px] text-text-muted font-mono">
                            {group.totalCount}
                          </span>
                        </button>

                        <Show when={isGroupOpen()}>
                          <div class="pl-2 py-0.5 space-y-0.5">
                            <For each={group.categories}>
                              {(cat) => {
                                const catKey = `${group.id}:${cat.name}`;
                                const isCatOpen = () => expandedCategories().has(catKey);
                                return (
                                  <div class="rounded overflow-hidden">
                                    <button
                                      type="button"
                                      onClick={() => toggleCategory(catKey)}
                                      class="w-full px-2 py-1 flex items-center justify-between hover:bg-bg-elevated text-text-muted hover:text-text-primary text-[11px] transition-colors rounded cursor-pointer"
                                    >
                                      <div class="flex items-center gap-1 truncate">
                                        <Show
                                          when={isCatOpen()}
                                          fallback={<ChevronRight size={10} class="text-text-muted shrink-0" />}
                                        >
                                          <ChevronDown size={10} class="text-text-muted shrink-0" />
                                        </Show>
                                        <span class="truncate">{cat.name}</span>
                                      </div>
                                      <span class="text-[9px] text-text-muted font-mono">
                                        {cat.examples.length}
                                      </span>
                                    </button>

                                    <Show when={isCatOpen()}>
                                      <div class="pl-4 pr-1 py-0.5 space-y-0.5">
                                        <For each={cat.examples}>
                                          {(ex) => {
                                            const isActive = () => props.activeFilePath === ex.inoPath;
                                            return (
                                              <button
                                                type="button"
                                                onClick={() => handleItemClick(ex)}
                                                class={`w-full text-left px-2 py-1 rounded text-[11px] font-mono transition-colors truncate block cursor-pointer ${
                                                  isActive()
                                                    ? "bg-bg-hover text-accent-text font-medium"
                                                    : "text-text-secondary hover:text-text-primary hover:bg-bg-elevated"
                                                }`}
                                                title={ex.inoPath}
                                              >
                                                {ex.name}
                                              </button>
                                            );
                                          }}
                                        </For>
                                      </div>
                                    </Show>
                                  </div>
                                );
                              }}
                            </For>
                          </div>
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </Show>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
};

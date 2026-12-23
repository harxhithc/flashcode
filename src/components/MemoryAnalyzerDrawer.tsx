import { Component, Show, For, createSignal, createMemo } from "solid-js";
import { Cpu, Search, ArrowUpDown, AlertTriangle } from "lucide-solid";
import { MemoryReport, formatBytes } from "../services/memoryAnalyzer";

interface MemoryAnalyzerDrawerProps {
  report: MemoryReport | null;
  onClose?: () => void;
}

export const MemoryAnalyzerDrawer: Component<MemoryAnalyzerDrawerProps> = (props) => {
  const [query, setQuery] = createSignal("");
  const [kindFilter, setKindFilter] = createSignal<"all" | "flash" | "ram">("all");
  const [sortAsc, setSortAsc] = createSignal(false);

  const filteredConsumers = createMemo(() => {
    const items = props.report?.topConsumers || [];
    const q = query().trim().toLowerCase();
    const kf = kindFilter();

    const filtered = items.filter((item) => {
      if (kf !== "all" && item.kind !== kf) return false;
      if (q && !item.name.toLowerCase().includes(q) && !item.section.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) =>
      sortAsc() ? a.sizeBytes - b.sizeBytes : b.sizeBytes - a.sizeBytes
    );
  });

  const barTone = (pct?: number | null) => {
    if (pct == null) return "bg-accent";
    if (pct > 95) return "bg-[#EF4444]";
    if (pct > 80) return "bg-[#F59E0B]";
    return "bg-[#10B981]";
  };

  const textTone = (pct?: number | null) => {
    if (pct == null) return "text-text-muted";
    if (pct > 95) return "text-[#EF4444]";
    if (pct > 80) return "text-[#F59E0B]";
    return "text-[#34D399]";
  };

  return (
    <div class="flex flex-col h-full bg-bg-canvas text-text-primary text-xs font-sans overflow-hidden">
      <Show
        when={props.report}
        fallback={
          <div class="flex-1 flex flex-col items-center justify-center text-text-muted p-4 text-center gap-1.5">
            <Cpu size={20} class="text-text-muted" />
            <p class="text-xs text-text-muted">No memory report yet</p>
            <p class="text-[11px] text-text-muted">
              Compile a sketch to view Flash and SRAM usage.
            </p>
          </div>
        }
      >
        {(report) => (
          <div class="flex-1 flex flex-col overflow-hidden">
            {/* Compact Flash + SRAM Summary Strip */}
            <div class="px-3 py-2 border-b border-border-subtle bg-bg-surface grid grid-cols-1 md:grid-cols-2 gap-3 shrink-0">
              <div class="flex flex-col gap-1">
                <div class="flex items-center justify-between text-[11px]">
                  <span class="text-text-secondary font-medium">
                    Flash{" "}
                    <span class="text-[10px] font-mono text-text-muted font-normal">
                      (.text {formatBytes(report().textBytes)})
                    </span>
                  </span>
                  <span class={`font-mono font-semibold tabular-nums ${textTone(report().flashPercent)}`}>
                    {formatBytes(report().flashUsedBytes)}
                    {report().flashLimitBytes ? ` / ${formatBytes(report().flashLimitBytes!)}` : ""}
                    {report().flashPercent != null ? ` (${report().flashPercent}%)` : ""}
                  </span>
                </div>
                <div class="w-full h-1 rounded-full bg-bg-hover overflow-hidden">
                  <div
                    class={`h-full transition-[width] duration-150 ease-out ${barTone(report().flashPercent)}`}
                    style={{ width: `${Math.min(100, Math.max(3, report().flashPercent ?? 35))}%` }}
                  />
                </div>
              </div>

              <div class="flex flex-col gap-1">
                <div class="flex items-center justify-between text-[11px]">
                  <span class="text-text-secondary font-medium">
                    SRAM{" "}
                    <span class="text-[10px] font-mono text-text-muted font-normal">
                      (.data {formatBytes(report().dataBytes)} · .bss {formatBytes(report().bssBytes)})
                    </span>
                  </span>
                  <span class={`font-mono font-semibold tabular-nums ${textTone(report().ramPercent)}`}>
                    {formatBytes(report().ramUsedBytes)}
                    {report().ramLimitBytes ? ` / ${formatBytes(report().ramLimitBytes!)}` : ""}
                    {report().ramPercent != null ? ` (${report().ramPercent}%)` : ""}
                  </span>
                </div>
                <div class="w-full h-1 rounded-full bg-bg-hover overflow-hidden">
                  <div
                    class={`h-full transition-[width] duration-150 ease-out ${barTone(report().ramPercent)}`}
                    style={{ width: `${Math.min(100, Math.max(3, report().ramPercent ?? 35))}%` }}
                  />
                </div>
              </div>
            </div>

            <Show when={(report().flashPercent ?? 0) > 80 || (report().ramPercent ?? 0) > 80}>
              <div class="px-3 py-1 border-b border-border-subtle bg-bg-elevated text-warning-text text-[11px] flex items-center gap-1.5 shrink-0">
                <AlertTriangle size={11} class="shrink-0" />
                <span>High memory utilization. Move lookup tables to PROGMEM or shrink static buffers.</span>
              </div>
            </Show>

            {/* Minimal Filter Bar + Symbol List */}
            <div class="px-3 py-1.5 border-b border-border-subtle flex items-center gap-2 shrink-0 bg-bg-canvas">
              <div class="relative flex-1 max-w-xs">
                <Search size={11} class="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
                <input
                  type="text"
                  value={query()}
                  onInput={(e) => setQuery(e.currentTarget.value)}
                  placeholder="Filter symbols..."
                  class="w-full pl-6 pr-2 py-1 rounded-md bg-bg-elevated border border-border-subtle hover:border-border-strong text-[11px] text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
                />
              </div>

              <div class="flex items-center gap-0.5 text-[10px] ml-auto">
                {(["all", "flash", "ram"] as const).map((k) => (
                  <button
                    type="button"
                    onClick={() => setKindFilter(k)}
                    class={`px-2 py-0.5 rounded capitalize cursor-pointer transition-colors ${
                      kindFilter() === k
                        ? "bg-bg-hover text-text-primary font-medium"
                        : "text-text-muted hover:text-text-secondary"
                    }`}
                  >
                    {k}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setSortAsc((p) => !p)}
                  class="ml-1 flex items-center gap-1 px-2 py-0.5 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated cursor-pointer"
                  title="Toggle sort order"
                >
                  <ArrowUpDown size={10} />
                  <span>{sortAsc() ? "Asc" : "Desc"}</span>
                </button>
              </div>
            </div>

            <div class="flex-1 overflow-y-auto">
              <Show
                when={filteredConsumers().length > 0}
                fallback={
                  <div class="py-4 text-center text-[11px] text-text-muted">
                    No matching symbols found
                  </div>
                }
              >
                <table class="w-full text-left border-collapse font-mono text-[11px]">
                  <tbody>
                    <For each={filteredConsumers()}>
                      {(sym) => (
                        <tr class="border-b border-border-subtle hover:bg-bg-elevated">
                          <td class="py-1 px-3 text-text-primary truncate max-w-[300px]" title={sym.name}>
                            {sym.name}
                          </td>
                          <td class="py-1 px-2 w-20">
                            <span
                              class={`text-[10px] ${
                                sym.kind === "ram"
                                  ? "text-warning-text"
                                  : "text-text-muted"
                              }`}
                            >
                              {sym.section}
                            </span>
                          </td>
                          <td class="py-1 px-3 text-right text-text-secondary w-24">
                            {formatBytes(sym.sizeBytes)}
                          </td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
};

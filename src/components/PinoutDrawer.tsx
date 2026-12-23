import { Component, For, Show, createMemo, createSignal } from "solid-js";
import { AlertTriangle, CheckCircle2, CircuitBoard, RefreshCw, Search, XCircle } from "lucide-solid";
import { LeftDrawerShell } from "./ui/LeftDrawerShell";
import { getBoardPinoutForFqbn, type BoardPinDefinition } from "../services/boardPinouts";
import type { PinDiagnostic, PinScanReport, PinUsageRef } from "../services/pinScanner";

interface PinoutDrawerProps {
  fqbn: string;
  report: PinScanReport | null;
  isScanning: boolean;
  onRefresh: () => void;
  onJumpToLine: (file: string, line: number) => void;
  onClose: () => void;
}

type FilterMode = "all" | "used" | "issues";

interface MergedPinRow {
  pin: number;
  label: string;
  aliases: string[];
  defaultRole?: string;
  caution?: string;
  usages: PinUsageRef[];
  diagnostics: PinDiagnostic[];
  status: "conflict" | "warning" | "used" | "available";
}

export const PinoutDrawer: Component<PinoutDrawerProps> = (props) => {
  const [searchQuery, setSearchQuery] = createSignal("");
  const [filterMode, setFilterMode] = createSignal<FilterMode>("all");

  const profile = createMemo(() => getBoardPinoutForFqbn(props.fqbn));

  const mergedRows = createMemo<MergedPinRow[]>(() => {
    const usagesByPin = new Map<number, PinUsageRef[]>();
    const diagsByPin = new Map<number, PinDiagnostic[]>();

    for (const u of props.report?.usages ?? []) {
      const list = usagesByPin.get(u.pin) ?? [];
      list.push(u);
      usagesByPin.set(u.pin, list);
    }
    for (const d of props.report?.diagnostics ?? []) {
      const list = diagsByPin.get(d.pin) ?? [];
      list.push(d);
      diagsByPin.set(d.pin, list);
    }

    const byPin = new Map<number, BoardPinDefinition>();
    for (const p of profile().pins) {
      byPin.set(p.pin, p);
    }
    for (const pin of usagesByPin.keys()) {
      if (!byPin.has(pin)) {
        byPin.set(pin, {
          pin,
          label: `GPIO ${pin}`,
          capabilities: ["GPIO"],
        });
      }
    }

    const rows: MergedPinRow[] = [];
    for (const [pin, def] of Array.from(byPin.entries()).sort((a, b) => a[0] - b[0])) {
      const usages = usagesByPin.get(pin) ?? [];
      const diagnostics = diagsByPin.get(pin) ?? [];
      const hasConflict = diagnostics.some((d) => d.severity === "conflict");
      const hasWarning = diagnostics.some((d) => d.severity === "warning");
      const status: MergedPinRow["status"] = hasConflict
        ? "conflict"
        : hasWarning
          ? "warning"
          : usages.length > 0
            ? "used"
            : "available";

      rows.push({
        pin,
        label: def.label,
        aliases: def.aliases ?? [],
        ...(def.defaultRole !== undefined ? { defaultRole: def.defaultRole } : {}),
        ...(def.caution !== undefined ? { caution: def.caution } : {}),
        usages,
        diagnostics,
        status,
      });
    }
    return rows;
  });

  const usedCount = createMemo(() => mergedRows().filter((r) => r.usages.length > 0).length);
  const issueCount = createMemo(() => mergedRows().filter((r) => r.diagnostics.length > 0).length);

  const filteredRows = createMemo(() => {
    const q = searchQuery().trim().toLowerCase();
    const mode = filterMode();
    return mergedRows().filter((row) => {
      if (mode === "used" && row.usages.length === 0) return false;
      if (mode === "issues" && row.diagnostics.length === 0) return false;
      if (!q) return true;
      return (
        row.label.toLowerCase().includes(q) ||
        String(row.pin) === q ||
        row.aliases.some((a) => a.toLowerCase().includes(q)) ||
        (row.defaultRole?.toLowerCase().includes(q) ?? false) ||
        row.usages.some(
          (u) =>
            u.operation.toLowerCase().includes(q) ||
            (u.symbol?.toLowerCase().includes(q) ?? false) ||
            u.file.toLowerCase().includes(q)
        ) ||
        row.diagnostics.some(
          (d) => d.title.toLowerCase().includes(q) || d.message.toLowerCase().includes(q)
        )
      );
    });
  });

  return (
    <LeftDrawerShell
      isOpen={true}
      title="Pinout & Conflicts"
      icon={<CircuitBoard class="w-3.5 h-3.5 text-accent-text" />}
      onClose={props.onClose}
      headerActions={
        <button
          type="button"
          onClick={() => props.onRefresh()}
          title="Re-scan sketch pins"
          class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-elevated transition-colors cursor-pointer"
        >
          <RefreshCw class={`w-3.5 h-3.5 ${props.isScanning ? "animate-spin text-accent-text" : ""}`} />
        </button>
      }
    >

      {/* Compact Board & Summary Bar */}
      <div class="px-3 py-2 border-b border-border-subtle flex items-center justify-between gap-2 text-[11px] shrink-0">
        <span class="font-medium text-text-primary truncate" title={`${profile().boardName} (${profile().voltage})`}>
          {profile().boardName}
        </span>
        <div class="flex items-center gap-2 shrink-0">
          <Show when={(props.report?.conflictCount ?? 0) > 0}>
            <span class="inline-flex items-center gap-1 text-rose-400 font-medium">
              <XCircle class="w-3 h-3" />
              {props.report?.conflictCount}
            </span>
          </Show>
          <Show when={(props.report?.warningCount ?? 0) > 0}>
            <span class="inline-flex items-center gap-1 text-amber-400 font-medium">
              <AlertTriangle class="w-3 h-3" />
              {props.report?.warningCount}
            </span>
          </Show>
          <span class="inline-flex items-center gap-1 text-emerald-400 font-medium">
            <CheckCircle2 class="w-3 h-3" />
            {usedCount()}
          </span>
        </div>
      </div>

      {/* Search & Filter */}
      <div class="p-2 border-b border-border-subtle space-y-1.5 shrink-0">
        <div class="relative">
          <Search class="w-3.5 h-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery()}
            onInput={(e) => setSearchQuery(e.currentTarget.value)}
            placeholder="Filter pins or symbols..."
            class="w-full pl-8 pr-2.5 py-1 text-xs rounded-md bg-bg-canvas border border-border-subtle hover:border-border-strong text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
          />
        </div>
        <div class="grid grid-cols-3 gap-1 bg-bg-elevated/60 p-0.5 rounded-md">
          <button
            type="button"
            onClick={() => setFilterMode("all")}
            class={`py-0.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
              filterMode() === "all"
                ? "bg-bg-hover text-text-primary"
                : "text-text-muted hover:text-text-muted"
            }`}
          >
            All ({mergedRows().length})
          </button>
          <button
            type="button"
            onClick={() => setFilterMode("used")}
            class={`py-0.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
              filterMode() === "used"
                ? "bg-bg-hover text-emerald-400"
                : "text-text-muted hover:text-text-muted"
            }`}
          >
            Used ({usedCount()})
          </button>
          <button
            type="button"
            onClick={() => setFilterMode("issues")}
            class={`py-0.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
              filterMode() === "issues"
                ? "bg-bg-hover text-rose-400"
                : "text-text-muted hover:text-text-muted"
            }`}
          >
            Issues ({issueCount()})
          </button>
        </div>
      </div>

      {/* Minimal Pin Rows */}
      <div class="flex-1 overflow-y-auto overscroll-contain no-scrollbar divide-y divide-border-subtle/40">
        <Show
          when={filteredRows().length > 0}
          fallback={
            <div class="px-3 py-8 text-center text-xs text-text-muted">
              No matching pins.
            </div>
          }
        >
          <For each={filteredRows()}>
            {(row) => (
              <div
                class="px-3 py-1.5 space-y-1 transition-colors hover:bg-bg-elevated"
                title={row.caution || row.defaultRole || row.label}
              >
                <div class="flex items-center justify-between gap-2 min-h-[22px]">
                  <div class="flex items-center gap-2 min-w-0">
                    <span
                      class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        row.status === "conflict"
                          ? "bg-danger"
                          : row.status === "warning"
                            ? "bg-warning"
                            : row.status === "used"
                              ? "bg-success"
                              : "bg-border-strong"
                      }`}
                    />
                    <span class="text-xs font-mono text-text-primary truncate">
                      {row.label}
                    </span>
                  </div>
                  <Show when={row.defaultRole}>
                    <span class="text-[10px] text-text-muted truncate max-w-[125px]">
                      {row.defaultRole}
                    </span>
                  </Show>
                </div>

                {/* Diagnostics (clickable jump-to-line) */}
                <For each={row.diagnostics}>
                  {(diag) => (
                    <button
                      type="button"
                      onClick={() => props.onJumpToLine(diag.file, diag.line)}
                      class={`w-full text-left px-2 py-1 text-[11px] border-l-2 transition-colors cursor-pointer hover:bg-bg-elevated ${
                        diag.severity === "conflict"
                          ? "border-danger/60 text-danger-text"
                          : "border-warning/60 text-warning-text"
                      }`}
                    >
                      <div class="flex items-center justify-between gap-2 font-medium">
                        <span class="truncate">{diag.title}</span>
                        <span class="font-mono text-[10px] opacity-80 shrink-0">
                          {diag.file}:{diag.line}
                        </span>
                      </div>
                    </button>
                  )}
                </For>

                {/* Usages (clickable jump-to-line) */}
                <Show when={row.usages.length > 0}>
                  <div class="space-y-0.5 pl-3.5">
                    <For each={row.usages}>
                      {(usage) => (
                        <button
                          type="button"
                          onClick={() => props.onJumpToLine(usage.file, usage.line)}
                          class="w-full flex items-center justify-between gap-2 py-0.5 px-1.5 rounded hover:bg-bg-elevated text-[11px] text-left transition-colors cursor-pointer"
                        >
                          <span class="font-mono text-text-muted truncate">
                            {usage.operation}
                            <Show when={usage.symbol}>
                              <span class="text-text-muted"> · {usage.symbol}</span>
                            </Show>
                          </span>
                          <span class="font-mono text-[10px] text-accent-text shrink-0">
                            {usage.file}:{usage.line}
                          </span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            )}
          </For>
        </Show>
      </div>
    </LeftDrawerShell>
  );
};

export default PinoutDrawer;

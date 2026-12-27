import { Component, For, Show, createMemo, createSignal, createEffect, onCleanup } from "solid-js";
import { Usb, Wifi, X, Check, RefreshCw, Lock, Plus } from "lucide-solid";
import { addManualOtaDevice, isOtaPort, otaDeviceToPortTarget } from "../services/ota";
import { SelectMenu } from "./ui/SelectMenu";
import { ModalShell } from "./ui/ModalShell";
import { PortListSkeleton } from "./ui/Skeletons";
import {
  type SerialPortInfo,
  type PortLockStatus,
  getPortLockStatuses,
  focusWindow,
  transferPortLock,
} from "../services/hardware";
import { getErrorMessage } from "../services/errors.ts";
import { getCurrentWindowLabel } from "../services/ipc.ts";
import { logger } from "../services/logger.ts";

interface PortSelectorModalProps {
  isOpen: boolean;
  ports: SerialPortInfo[];
  selectedPort: SerialPortInfo | null;
  uploadSpeed?: string | number;
  onSelectSpeed?: (speed: string | number) => void;
  onSelect: (port: SerialPortInfo) => void;
  onRefresh: () => void;
  onClose: () => void;
}

export const PortSelectorModal: Component<PortSelectorModalProps> = (props) => {
  const [isRefreshing, setIsRefreshing] = createSignal(false);
  const [lockedPorts, setLockedPorts] = createSignal<PortLockStatus[]>([]);
  const [showManualOta, setShowManualOta] = createSignal(false);
  const [manualOtaIp, setManualOtaIp] = createSignal("");
  const [manualOtaError, setManualOtaError] = createSignal<string | null>(null);
  const [isAddingManualOta, setIsAddingManualOta] = createSignal(false);
  const currentWin = getCurrentWindowLabel();

  const fetchLocks = async () => {
    try {
      const locks = await getPortLockStatuses();
      setLockedPorts(locks);
    } catch (err: unknown) {
      logger.debug("ports", "failed to fetch port lock statuses", err);
    }
  };

  createEffect(() => {
    if (props.isOpen) {
      void props.ports;
      void fetchLocks();
    }
  });

  createEffect(() => {
    if (props.isOpen) {
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") props.onClose();
      };
      window.addEventListener("keydown", handleKeyDown);
      onCleanup(() => window.removeEventListener("keydown", handleKeyDown));
    }
  });

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([props.onRefresh(), fetchLocks()]);
    } finally {
      setTimeout(() => setIsRefreshing(false), 300);
    }
  };

  const usbPorts = createMemo(() => props.ports.filter((p) => !p.isOta && !isOtaPort(p.port_name)));
  const otaPorts = createMemo(() => props.ports.filter((p) => p.isOta || isOtaPort(p.port_name)));

  const handleAddManualOta = async (e: Event) => {
    e.preventDefault();
    setManualOtaError(null);
    const raw = manualOtaIp().trim();
    if (!raw) {
      setManualOtaError("Enter a board IP (e.g. 192.168.1.50).");
      return;
    }
    const [ipPart, portPart] = raw.includes(":") && !raw.includes("::") ? raw.split(":") : [raw, undefined];
    const parsedPort = portPart ? Number(portPart) : undefined;
    if (portPart && (!Number.isInteger(parsedPort) || parsedPort! <= 0 || parsedPort! > 65535)) {
      setManualOtaError("Port must be between 1 and 65535.");
      return;
    }
    setIsAddingManualOta(true);
    try {
      const dev = await addManualOtaDevice(ipPart ?? raw, parsedPort);
      const target = otaDeviceToPortTarget(dev);
      await props.onRefresh();
      props.onSelect(target);
      setManualOtaIp("");
      setShowManualOta(false);
      props.onClose();
    } catch (err) {
      setManualOtaError(getErrorMessage(err));
    } finally {
      setIsAddingManualOta(false);
    }
  };

  return (
    <ModalShell
      isOpen={props.isOpen}
      onClose={props.onClose}
      titleId="port-selector-modal-title"
      size="sm"
      class="max-w-md"
    >
      <div class="overflow-hidden font-sans text-sm">
          {/* Header */}
          <div class="h-12 px-4 border-b border-border-subtle flex items-center justify-between">
            <div class="flex items-center gap-2 text-text-primary font-semibold">
              <Usb size={16} class="text-success-text" aria-hidden="true" />
              <span id="port-selector-modal-title">Select Serial Port</span>
            </div>
            <div class="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRefresh}
                aria-label="Rescan USB ports"
                class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors focus-visible:outline-none"
                title="Rescan USB ports"
              >
                <RefreshCw size={15} class={isRefreshing() ? "animate-spin text-accent-text" : ""} aria-hidden="true" />
              </button>
              <button
                onClick={props.onClose}
                title="Close (Esc)"
                aria-label="Close"
                class="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {/* List */}
          <div class="p-3 max-h-80 overflow-y-auto overscroll-contain space-y-1.5">
            <Show
              when={!(isRefreshing() && props.ports.length === 0)}
              fallback={<PortListSkeleton count={3} />}
            >
              <Show
                when={props.ports.length > 0}
                fallback={
                  <div class="text-center py-5 px-3 text-xs text-text-muted space-y-1.5">
                    <p>No USB serial ports or Wi-Fi OTA devices detected.</p>
                    <p class="text-[11px] text-text-muted">
                      Wireless OTA requires <code class="text-text-muted">ArduinoOTA.begin()</code> running on your board.
                    </p>
                  </div>
                }
              >
              <Show when={usbPorts().length > 0}>
                <div class="px-1 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted flex items-center gap-1.5">
                  <Usb size={11} class="text-[#10B981]" />
                  <span>USB Serial Ports</span>
                </div>
              </Show>
              <For each={usbPorts()}>
                {(port) => {
                  const isSelected = () => props.selectedPort?.port_name === port.port_name;
                  const lockInfo = () =>
                    lockedPorts().find(
                      (l) =>
                        l.port_name === port.port_name &&
                        ((l.owner_window && l.owner_window !== currentWin) || l.is_external_process)
                    );
                  const isLockedByOther = () => !!lockInfo();

                  return (
                    <div
                      class={`w-full p-3 rounded-lg border transition-colors duration-150 ease-out flex items-center justify-between gap-2 ${
                        isLockedByOther()
                          ? "bg-bg-surface border-border-subtle text-text-secondary hover:bg-bg-elevated hover:border-border-strong"
                          : isSelected()
                          ? "bg-bg-elevated border-border-strong text-text-primary"
                          : "bg-bg-surface border-border-subtle text-text-muted hover:bg-bg-elevated hover:text-text-primary"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (isLockedByOther()) {
                            if (!lockInfo()!.is_external_process && lockInfo()!.owner_window) {
                              focusWindow(lockInfo()!.owner_window!);
                              props.onClose();
                              return;
                            }
                            // External OS process: Take over
                            transferPortLock(port.port_name, currentWin)
                              .then(() => {
                                props.onSelect(port);
                                props.onClose();
                              })
                              .catch(() => {});
                            return;
                          }
                          props.onSelect(port);
                          props.onClose();
                        }}
                        class="flex-1 min-w-0 text-left cursor-pointer focus-visible:outline-none rounded"
                        title={
                          isLockedByOther()
                            ? lockInfo()!.is_external_process
                              ? `In use by external FlashCode instance (PID ${lockInfo()!.owner_pid || "ext"}). Click or use Take Over.`
                              : `In use by Window '${lockInfo()!.owner_window}'. Click to switch to that window.`
                            : `Select port ${port.port_name}`
                        }
                      >
                        <div class="font-medium text-text-primary flex items-center gap-2">
                          <span
                            class={`w-2 h-2 rounded-full ${
                              isLockedByOther()
                                ? "bg-warning"
                                : isSelected()
                                ? "bg-success"
                                : "bg-success/60"
                            }`}
                          />
                          <span>{port.port_name}</span>
                          <Show when={isLockedByOther()}>
                            <span class="ml-2 text-[10px] font-sans font-medium text-warning-text flex items-center gap-1">
                              <Lock size={10} aria-hidden="true" />
                              <span>
                                In Use (
                                {lockInfo()!.is_external_process
                                  ? `PID ${lockInfo()!.owner_pid || "ext"}`
                                  : lockInfo()!.owner_window}
                                )
                              </span>
                            </span>
                          </Show>
                        </div>
                        <div class="text-xs text-text-muted mt-0.5">
                          {isLockedByOther()
                            ? lockInfo()!.is_external_process
                              ? `${port.description} — In use by another FlashCode instance (PID ${lockInfo()!.owner_pid || "ext"}). Click to take over.`
                              : `${port.description} — Click to switch to active window`
                            : port.description}
                        </div>
                      </button>
                      <Show
                        when={isLockedByOther()}
                        fallback={
                          <Show when={isSelected()}>
                            <Check size={16} class="text-[#10B981] shrink-0" aria-hidden="true" />
                          </Show>
                        }
                      >
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            await transferPortLock(port.port_name, currentWin);
                            props.onSelect(port);
                            props.onClose();
                          }}
                          class="px-2 py-1 rounded text-xs font-sans font-medium bg-bg-hover hover:bg-border-strong text-text-primary border border-border-subtle transition-colors shrink-0 focus-visible:outline-none"
                          title={`Transfer ${port.port_name} to this window`}
                        >
                          Take Over
                        </button>
                      </Show>
                    </div>
                  );
                }}
              </For>

              <Show when={otaPorts().length > 0}>
                <div class="px-1 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted flex items-center gap-1.5">
                  <Wifi size={11} class="text-accent-text" />
                  <span>Network Devices (OTA)</span>
                </div>
                <For each={otaPorts()}>
                  {(port) => {
                    const isSelected = () => props.selectedPort?.port_name === port.port_name;
                    return (
                      <button
                        onClick={() => {
                          props.onSelect(port);
                          props.onClose();
                        }}
                        class={`w-full text-left p-3 rounded-lg border transition-colors duration-150 ease-out flex items-center justify-between ${
                          isSelected()
                            ? "bg-bg-elevated border-border-strong text-text-primary"
                            : "bg-bg-surface border-border-subtle text-text-muted hover:bg-bg-elevated hover:text-text-primary"
                        }`}
                        title={`Select OTA target ${port.ipAddress || port.port_name}`}
                      >
                        <div class="min-w-0">
                          <div class="font-medium text-text-primary flex items-center gap-2">
                            <Wifi size={13} class="text-accent-text shrink-0" />
                            <span class="truncate">{port.hostname || port.ipAddress || port.port_name}</span>
                            <Show when={port.boardHint}>
                              <span class="px-1.5 py-0.5 rounded text-[10px] font-mono bg-bg-hover text-text-muted shrink-0">
                                {port.boardHint}
                              </span>
                            </Show>
                            <Show when={port.authRequired}>
                              <span
                                class="text-[10px] font-sans text-warning-text flex items-center gap-1 shrink-0"
                                title="OTA password required"
                              >
                                <Lock size={10} />
                                <span>Auth</span>
                              </span>
                            </Show>
                          </div>
                          <div class="text-xs text-text-muted mt-0.5 font-mono">
                            {port.ipAddress}:{port.otaPort || 3232} · mDNS ArduinoOTA
                          </div>
                        </div>
                        <Show when={isSelected()}>
                          <Check size={16} class="text-accent-text shrink-0" />
                        </Show>
                      </button>
                    );
                  }}
                </For>
              </Show>
              </Show>

              {/* Manual OTA IP Fallback (for routers blocking mDNS multicast) */}
              <div class="pt-1.5 border-t border-border-subtle">
                <Show
                  when={showManualOta()}
                  fallback={
                    <button
                      type="button"
                      onClick={() => {
                        setManualOtaError(null);
                        setShowManualOta(true);
                      }}
                      class="w-full py-1.5 px-2.5 rounded-md text-xs text-text-muted hover:text-accent-text hover:bg-bg-elevated flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Plus size={13} />
                      <span>Connect OTA Device by IP</span>
                    </button>
                  }
                >
                  <form onSubmit={handleAddManualOta} class="p-2 rounded-lg bg-bg-surface border border-border-subtle space-y-2">
                    <div class="flex items-center justify-between text-[11px] text-text-muted">
                      <span>Manual OTA IP Address</span>
                      <button
                        type="button"
                        onClick={() => setShowManualOta(false)}
                        class="text-text-muted hover:text-text-primary cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                    <div class="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={manualOtaIp()}
                        onInput={(e) => setManualOtaIp(e.currentTarget.value)}
                        placeholder="192.168.1.50 or 192.168.1.50:3232"
                        class="flex-1 px-2.5 py-1.5 rounded-md bg-bg-canvas border border-border-subtle hover:border-border-strong text-xs font-mono text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
                      />
                      <button
                        type="submit"
                        disabled={isAddingManualOta()}
                        class="px-2.5 py-1.5 rounded bg-accent hover:bg-accent-hover text-accent-fg font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isAddingManualOta() ? "Adding..." : "Connect"}
                      </button>
                    </div>
                    <Show when={manualOtaError()}>
                      <p class="text-[11px] text-rose-400">{manualOtaError()}</p>
                    </Show>
                  </form>
                </Show>
              </div>
            </Show>
          </div>
          {/* Baud Rate Option */}
          <div class="px-4 py-2.5 bg-bg-surface border-t border-border-subtle flex items-center justify-between text-xs">
            <span class="text-text-muted">Upload Baud Rate:</span>
            <SelectMenu
              size="sm"
              searchable={false}
              menuAlign="right"
              value={String(props.uploadSpeed || "auto")}
              options={[
                { value: "auto", label: "Auto (921600 ESP32 / Auto-Fallback)" },
                { value: "921600", label: "921600 (Ultra-Fast)" },
                { value: "460800", label: "460800 (Fast)" },
                { value: "115200", label: "115200 (Safe Standard)" },
                { value: "57600", label: "57600 (Low Speed)" },
              ]}
              onChange={(val) => props.onSelectSpeed?.(val)}
              minMenuWidth={256}
              triggerClass="bg-bg-elevated rounded-lg"
              ariaLabel="Upload Baud Rate"
            />
          </div>
        </div>
    </ModalShell>
  );
};

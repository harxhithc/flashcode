import { createSignal, Show } from "solid-js";
import type { SerialPortInfo } from "../../services/hardware";
import { extractOtaIp, setOtaPassword } from "../../services/ota";
import { logger } from "../../services/logger.ts";
import { ModalShell } from "../ui/ModalShell";

export interface OtaPasswordModalProps {
  prompt: {
    port: SerialPortInfo;
    resolve: (password: string | null) => void;
  } | null;
  onClose: () => void;
}

export default function OtaPasswordModal(props: OtaPasswordModalProps) {
  const [otaPwdInput, setOtaPwdInput] = createSignal("");
  const [otaSaveToKeychain, setOtaSaveToKeychain] = createSignal(true);

  const handleDismiss = () => {
    const promptState = props.prompt;
    if (!promptState) return;
    const res = promptState.resolve;
    props.onClose();
    res(null);
  };

  return (
    <ModalShell
      isOpen={Boolean(props.prompt)}
      onClose={handleDismiss}
      titleId="ota-password-modal-title"
      size="sm"
    >
      <Show when={props.prompt}>
        {(promptState) => (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const pwd = otaPwdInput();
              const targetIp =
                promptState().port.ipAddress || extractOtaIp(promptState().port.port_name);
              if (otaSaveToKeychain() && pwd) {
                await setOtaPassword(targetIp, pwd).catch((err: unknown) => {
                  logger.warn("ota", "set OTA password failed", err);
                });
              }
              const res = promptState().resolve;
              props.onClose();
              res(pwd);
            }}
            class="p-4 space-y-3 font-sans text-sm"
          >
            <div class="space-y-1">
              <h3
                id="ota-password-modal-title"
                class="text-sm font-semibold text-text-primary"
              >
                OTA Upload Password
              </h3>
              <p class="text-xs text-text-muted">
                Enter the ArduinoOTA password for{" "}
                <span class="font-mono text-accent-text">
                  {promptState().port.hostname ||
                    promptState().port.ipAddress ||
                    promptState().port.port_name}
                </span>
              </p>
            </div>
            <input
              type="password"
              autofocus
              aria-label="OTA upload password"
              value={otaPwdInput()}
              onInput={(e) => setOtaPwdInput(e.currentTarget.value)}
              placeholder="OTA password"
              class="w-full px-3 py-2 rounded-lg bg-bg-canvas border border-border-control hover:border-border-strong focus:border-accent text-xs font-mono text-text-primary placeholder:text-text-placeholder focus:outline-none transition-colors"
            />
            <label class="flex items-center gap-2 text-xs text-text-muted cursor-pointer select-none">
              <input
                type="checkbox"
                checked={otaSaveToKeychain()}
                onChange={(e) => setOtaSaveToKeychain(e.currentTarget.checked)}
                class="rounded border-border-control bg-bg-canvas accent-accent focus-visible:outline-none"
              />
              <span>Save to OS Keychain</span>
            </label>
            <div class="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={handleDismiss}
                class="px-3 py-1.5 rounded-lg text-xs text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer focus-visible:outline-none"
              >
                Cancel
              </button>
              <button
                type="submit"
                class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-accent hover:bg-accent-hover text-accent-fg transition-colors cursor-pointer focus-visible:outline-none"
              >
                Upload
              </button>
            </div>
          </form>
        )}
      </Show>
    </ModalShell>
  );
}

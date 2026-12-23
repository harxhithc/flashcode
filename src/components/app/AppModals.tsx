import { Component, Show, Suspense, lazy } from "solid-js";
import type { SerialPortInfo } from "../../services/hardware";
import type { OtaPasswordPromptState, PendingAgentDiff } from "../../hooks/useAppOverlays";
import { ModalShellSkeleton } from "../ui/Skeletons";

const PortSelectorModal = lazy(() =>
  import("../PortSelectorModal").then((m) => ({ default: m.PortSelectorModal }))
);
const UpdateModal = lazy(() =>
  import("../modals/UpdateModal").then((m) => ({ default: m.UpdateModal }))
);
const SettingsModal = lazy(() =>
  import("../modals/SettingsModal").then((m) => ({ default: m.SettingsModal }))
);
const AgentDiffModal = lazy(() =>
  import("../AgentDiffModal").then((m) => ({ default: m.AgentDiffModal }))
);
const OtaPasswordModal = lazy(() => import("../modals/OtaPasswordModal"));

export interface AppModalsProps {
  portModalEverOpened: boolean;
  isPortModalOpen: boolean;
  ports: SerialPortInfo[];
  selectedPort: SerialPortInfo | null;
  uploadSpeed: string | number;
  onSelectSpeed: (speed: string | number) => void;
  onSelectPort: (port: SerialPortInfo) => void;
  onRefreshPorts: () => void;
  onClosePortModal: () => void;
  updateModalEverOpened: boolean;
  isUpdateModalOpen: boolean;
  onCloseUpdateModal: () => void;
  onOpenUpdateModal: () => void;
  settingsModalEverOpened: boolean;
  isSettingsModalOpen: boolean;
  onCloseSettingsModal: () => void;
  isCompiling: boolean;
  isUploading: boolean;
  hasUnsavedChanges: boolean;
  pendingAgentDiff: PendingAgentDiff | null;
  onClearPendingAgentDiff: () => void;
  otaPasswordPrompt: OtaPasswordPromptState | null;
  onCloseOtaPasswordPrompt: () => void;
}

export const AppModals: Component<AppModalsProps> = (props) => (
  <>
    <Show when={props.portModalEverOpened}>
      <Suspense
        fallback={
          <Show when={props.isPortModalOpen}>
            <ModalShellSkeleton size="md" label="Loading Port Selector" />
          </Show>
        }
      >
        <PortSelectorModal
          isOpen={props.isPortModalOpen}
          ports={props.ports}
          selectedPort={props.selectedPort}
          uploadSpeed={props.uploadSpeed}
          onSelectSpeed={props.onSelectSpeed}
          onSelect={props.onSelectPort}
          onRefresh={props.onRefreshPorts}
          onClose={props.onClosePortModal}
        />
      </Suspense>
    </Show>

    <Show when={props.updateModalEverOpened}>
      <Suspense
        fallback={
          <Show when={props.isUpdateModalOpen}>
            <ModalShellSkeleton size="md" label="Loading Updater" />
          </Show>
        }
      >
        <UpdateModal
          isOpen={props.isUpdateModalOpen}
          onClose={props.onCloseUpdateModal}
          isCompiling={props.isCompiling}
          isUploading={props.isUploading}
        />
      </Suspense>
    </Show>

    <Show when={props.settingsModalEverOpened}>
      <Suspense
        fallback={
          <Show when={props.isSettingsModalOpen}>
            <ModalShellSkeleton size="md" label="Loading Settings" />
          </Show>
        }
      >
        <SettingsModal
          isOpen={props.isSettingsModalOpen}
          onClose={props.onCloseSettingsModal}
          onOpenUpdateModal={props.onOpenUpdateModal}
          isCompiling={props.isCompiling}
          isUploading={props.isUploading}
          hasUnsavedChanges={props.hasUnsavedChanges}
        />
      </Suspense>
    </Show>

    <Suspense>
      <Show when={props.pendingAgentDiff}>
        {(diffReq) => (
          <AgentDiffModal
            isOpen={true}
            fileName={diffReq().fileName}
            originalCode={diffReq().originalCode}
            proposedCode={diffReq().proposedCode}
            reason={diffReq().reason}
            onAccept={(mergedCode) => {
              diffReq().onConfirm(mergedCode);
              props.onClearPendingAgentDiff();
            }}
            onReject={props.onClearPendingAgentDiff}
          />
        )}
      </Show>
    </Suspense>

    <Show when={props.otaPasswordPrompt}>
      <Suspense>
        <OtaPasswordModal
          prompt={props.otaPasswordPrompt}
          onClose={props.onCloseOtaPasswordPrompt}
        />
      </Suspense>
    </Show>
  </>
);

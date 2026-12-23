import { Component } from "solid-js";
import {
  DEFAULT_MAX_AGENT_STEPS,
  MAX_AGENT_STEPS_CAP,
  MIN_AGENT_STEPS,
} from "../../services/agent/toolPolicy";

export interface AgentSettingsProps {
  untilResolved: boolean;
  maxAgentSteps: number;
  autoApproveLibs: boolean;
  onToggleUntilResolved: () => void;
  onMaxAgentStepsInput: (raw: string) => void;
  onToggleAutoApproveLibs: () => void;
}

export const AgentSettings: Component<AgentSettingsProps> = (props) => (
  <div class="p-3.5 rounded-lg bg-bg-elevated border border-border-subtle flex flex-col gap-3">
    <div class="flex items-center justify-between gap-3">
      <div class="flex flex-col gap-0.5">
        <span class="font-medium text-text-primary">Run Until Resolved</span>
        <span class="text-[11px] text-text-muted">
          Keep iterating up to the {MAX_AGENT_STEPS_CAP}-step safety ceiling until the fix compiles cleanly
        </span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={props.untilResolved}
        onClick={props.onToggleUntilResolved}
        class={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors duration-150 ease-in-out cursor-pointer focus-visible:outline-none ${
          props.untilResolved ? "bg-accent" : "bg-border-strong"
        }`}
      >
        <span
          class={`pointer-events-none inline-block h-4 w-4 transform rounded-full shadow-sm transition duration-150 ease-in-out ${
            props.untilResolved ? "translate-x-4 bg-accent-fg" : "translate-x-0 bg-white"
          }`}
        />
      </button>
    </div>

    <div class="flex items-center justify-between gap-3 pt-2 border-t border-border-subtle">
      <div class="flex flex-col gap-0.5">
        <span class="font-medium text-text-primary">Autonomous Agent Max Steps</span>
        <span class="text-[11px] text-text-muted">
          {props.untilResolved
            ? `Bypassed while Run Until Resolved is active (ceiling ${MAX_AGENT_STEPS_CAP})`
            : `Iteration cap for Self-Heal loop (${MIN_AGENT_STEPS}–${MAX_AGENT_STEPS_CAP}, default ${DEFAULT_MAX_AGENT_STEPS})`}
        </span>
      </div>
      <input
        type="number"
        min={MIN_AGENT_STEPS}
        max={MAX_AGENT_STEPS_CAP}
        disabled={props.untilResolved}
        value={props.untilResolved ? MAX_AGENT_STEPS_CAP : props.maxAgentSteps}
        onInput={(e) => props.onMaxAgentStepsInput(e.currentTarget.value)}
        class={`w-16 px-2 py-1 rounded-md bg-bg-canvas border border-border-subtle hover:border-border-strong text-center text-text-primary font-mono text-[12px] focus:outline-none focus:border-accent transition-colors ${
          props.untilResolved ? "opacity-50 cursor-not-allowed" : ""
        }`}
      />
    </div>

    <div class="flex items-center justify-between gap-3 pt-2 border-t border-border-subtle">
      <div class="flex flex-col gap-0.5">
        <span class="font-medium text-text-primary">Auto-Approve Library Installs</span>
        <span class="text-[11px] text-text-muted">
          Install missing libraries without prompting
        </span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={props.autoApproveLibs}
        onClick={props.onToggleAutoApproveLibs}
        class={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors duration-150 ease-in-out cursor-pointer focus-visible:outline-none ${
          props.autoApproveLibs ? "bg-accent" : "bg-border-strong"
        }`}
      >
        <span
          class={`pointer-events-none inline-block h-4 w-4 transform rounded-full shadow-sm transition duration-150 ease-in-out ${
            props.autoApproveLibs ? "translate-x-4 bg-accent-fg" : "translate-x-0 bg-white"
          }`}
        />
      </button>
    </div>
  </div>
);

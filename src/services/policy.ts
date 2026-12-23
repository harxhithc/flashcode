import { invokeCommand } from "./ipc.ts";
import { createSignal } from "solid-js";
import { isTauri } from "./utils.ts";
import {
  DEFAULT_GOVERNANCE_POLICY,
  type GovernancePolicy,
  isEndpointAllowedByPolicy,
} from "./policyHelpers.ts";

export { DEFAULT_GOVERNANCE_POLICY, isEndpointAllowedByPolicy };
export type { GovernancePolicy };

const [governancePolicy, setGovernancePolicy] = createSignal<GovernancePolicy>({
  ...DEFAULT_GOVERNANCE_POLICY,
});

export function useGovernancePolicy() {
  return governancePolicy;
}

export async function refreshGovernancePolicy(): Promise<GovernancePolicy> {
  if (!isTauri()) {
    return governancePolicy();
  }
  try {
    const policy = await invokeCommand<GovernancePolicy>("get_governance_policy");
    setGovernancePolicy(policy);
    return policy;
  } catch (e) {
    console.warn("Failed to load governance policy:", e);
    return governancePolicy();
  }
}

export async function setAirGappedMode(enabled: boolean): Promise<GovernancePolicy> {
  if (!isTauri()) {
    const next: GovernancePolicy = {
      ...governancePolicy(),
      airGappedMode: enabled,
      policySource: "user",
    };
    setGovernancePolicy(next);
    return next;
  }
  const updated = await invokeCommand<GovernancePolicy>("set_air_gapped_mode", { enabled });
  setGovernancePolicy(updated);
  return updated;
}

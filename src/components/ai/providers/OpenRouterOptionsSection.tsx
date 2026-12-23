import { Component } from "solid-js";
import type { OpenRouterDataCollection, OpenRouterProviderSort } from "../../../services/ai";
import { SelectMenu } from "../../ui/SelectMenu";
import type { AIProvidersViewProps } from "../AIProvidersView";

export interface OpenRouterOptionsSectionProps {
  viewProps: AIProvidersViewProps;
  inputCls: string;
  switchToggle: Component<{ checked: boolean; title?: string; onToggle: () => void }>;
}

export const OpenRouterOptionsSection: Component<OpenRouterOptionsSectionProps> = (props) => {
  const vp = () => props.viewProps;
  const SwitchToggle = props.switchToggle;

  return (
    <div class="pt-2 border-t border-border-subtle space-y-2.5">
      <div class="text-[10px] font-semibold uppercase tracking-wider text-text-muted">
        OpenRouter Routing & Privacy
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[10px] text-text-muted font-sans block">Routing Priority</label>
          <SelectMenu
            size="xs"
            value={vp().openRouterSortInput}
            options={[
              { value: "default", label: "Default" },
              { value: "price", label: "Lowest Price" },
              { value: "throughput", label: "Top Throughput" },
              { value: "latency", label: "Lowest Latency" },
            ]}
            onChange={(val) => vp().onOpenRouterSortInput(val as OpenRouterProviderSort)}
            searchable={false}
            ariaLabel="OpenRouter Routing Priority"
          />
        </div>
        <div class="space-y-1">
          <label class="text-[10px] text-text-muted font-sans block">Data Collection</label>
          <SelectMenu
            size="xs"
            value={vp().openRouterDataCollectionInput}
            options={[
              { value: "default", label: "Account Default" },
              { value: "allow", label: "Allow" },
              { value: "deny", label: "Deny (Private)" },
            ]}
            onChange={(val) =>
              vp().onOpenRouterDataCollectionInput(val as OpenRouterDataCollection)
            }
            searchable={false}
            ariaLabel="OpenRouter Data Collection"
          />
        </div>
      </div>

      <div class="flex items-center justify-between gap-2">
        <div>
          <div class="text-[11px] font-medium text-text-primary">Allow Provider Fallbacks</div>
          <div class="text-[10px] text-text-muted">
            Let OpenRouter fail over across upstream providers
          </div>
        </div>
        <SwitchToggle
          checked={vp().openRouterAllowFallbacksInput}
          onToggle={() =>
            vp().onOpenRouterAllowFallbacksInput(!vp().openRouterAllowFallbacksInput)
          }
        />
      </div>

      <div class="flex items-center justify-between gap-2">
        <div>
          <div class="text-[11px] font-medium text-text-primary">Zero Data Retention (ZDR)</div>
          <div class="text-[10px] text-text-muted">
            Restrict routing to zero-retention endpoints
          </div>
        </div>
        <SwitchToggle
          checked={vp().openRouterZdrInput}
          onToggle={() => vp().onOpenRouterZdrInput(!vp().openRouterZdrInput)}
        />
      </div>

      <div class="space-y-1">
        <label class="text-[10px] text-text-muted font-sans block">
          Preferred Providers (comma-separated)
        </label>
        <input
          type="text"
          value={vp().openRouterOrderInput}
          onInput={(e) => vp().onOpenRouterOrderInput(e.currentTarget.value)}
          placeholder="e.g. anthropic, google-vertex, fireworks"
          class={props.inputCls}
        />
      </div>
      <div class="space-y-1">
        <label class="text-[10px] text-text-muted font-sans block">
          Ignored Providers (comma-separated)
        </label>
        <input
          type="text"
          value={vp().openRouterIgnoreInput}
          onInput={(e) => vp().onOpenRouterIgnoreInput(e.currentTarget.value)}
          placeholder="e.g. together, azure"
          class={props.inputCls}
        />
      </div>
      <div class="space-y-1">
        <label class="text-[10px] text-text-muted font-sans block">
          Fallback Models (comma-separated)
        </label>
        <input
          type="text"
          value={vp().openRouterFallbackModelsInput}
          onInput={(e) => vp().onOpenRouterFallbackModelsInput(e.currentTarget.value)}
          placeholder="e.g. anthropic/claude-3.7-sonnet, deepseek/deepseek-chat-v3-0324"
          class={props.inputCls}
        />
      </div>

      <div class="grid grid-cols-2 gap-2">
        <div class="space-y-1">
          <label class="text-[10px] text-text-muted font-sans block">Site URL (Referer)</label>
          <input
            type="text"
            value={vp().openRouterSiteUrlInput}
            onInput={(e) => vp().onOpenRouterSiteUrlInput(e.currentTarget.value)}
            placeholder="https://flashcodeide.com"
            class={props.inputCls}
          />
        </div>
        <div class="space-y-1">
          <label class="text-[10px] text-text-muted font-sans block">App Name (X-Title)</label>
          <input
            type="text"
            value={vp().openRouterAppNameInput}
            onInput={(e) => vp().onOpenRouterAppNameInput(e.currentTarget.value)}
            placeholder="FlashCode IDE"
            class={props.inputCls}
          />
        </div>
      </div>
    </div>
  );
};

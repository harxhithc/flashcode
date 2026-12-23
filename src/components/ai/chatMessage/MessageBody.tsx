import { Component, For, Show } from "solid-js";
import { parseCodeFenceBlock } from "../../../services/ui/chatMessageModel";
import { stripThinkTags } from "../agentResponseParser";

export interface MessageBodyProps {
  msgId: string;
  isFlash: boolean;
  displayText: string;
  hasEditAction: boolean;
  copiedCodeId: string | null;
  appliedCodeId: string | null;
  onApplyCode: (code: string, reason?: string) => void;
  onSetCopiedCodeId: (id: string | null) => void;
  onSetAppliedCodeId: (id: string | null) => void;
}

const renderInlineTokens = (text: string) => {
  const tokens = text.split(/(\*\*.*?\*\*|`.*?`)/g);
  return (
    <For each={tokens}>
      {(token) => {
        if (token.startsWith("**") && token.endsWith("**")) {
          return <strong class="font-semibold text-text-primary">{token.slice(2, -2)}</strong>;
        }
        if (token.startsWith("`") && token.endsWith("`")) {
          return (
            <code class="px-1 py-0.5 rounded bg-bg-hover text-accent-text text-[10.5px] font-mono mx-0.5 break-all">
              {token.slice(1, -1)}
            </code>
          );
        }
        return <span>{token}</span>;
      }}
    </For>
  );
};

const formatMarkdownText = (text: string) => {
  const lines = stripThinkTags(text).split("\n");
  return (
    <div class="space-y-1.5 font-sans text-[12px] leading-relaxed text-text-secondary">
      <For each={lines}>
        {(rawLine) => {
          const trimmed = rawLine.trim();
          if (!trimmed) return <div class="h-1" />;

          const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
          if (headingMatch?.[2]) {
            return (
              <div class="text-[11px] font-semibold uppercase tracking-wide text-text-muted pt-1">
                {renderInlineTokens(headingMatch[2])}
              </div>
            );
          }

          const bulletMatch = trimmed.match(/^[-*]\s+(.+)$/);
          if (bulletMatch?.[1]) {
            return (
              <div class="flex items-start gap-2 pl-1">
                <span class="text-accent-text leading-relaxed select-none">•</span>
                <div class="min-w-0 flex-1">{renderInlineTokens(bulletMatch[1])}</div>
              </div>
            );
          }

          const numMatch = trimmed.match(/^(\d+\.)\s+(.+)$/);
          if (numMatch?.[1] && numMatch[2]) {
            return (
              <div class="flex items-start gap-2 pl-1">
                <span class="text-text-muted font-medium shrink-0 select-none">{numMatch[1]}</span>
                <div class="min-w-0 flex-1">{renderInlineTokens(numMatch[2])}</div>
              </div>
            );
          }

          return <p class="break-words">{renderInlineTokens(rawLine)}</p>;
        }}
      </For>
    </div>
  );
};

export const MessageBody: Component<MessageBodyProps> = (props) => {
  const parts = () => (props.displayText ? props.displayText.split(/(```[\s\S]*?```)/g) : []);

  return (
    <For each={parts()}>
      {(part, idx) => {
        if (part.startsWith("```") && part.endsWith("```") && !props.hasEditAction) {
          const block = parseCodeFenceBlock(part);
          const isCodeApplyable = props.isFlash && block.isApplyableLanguage;
          const codeId = `${props.msgId}-${idx()}`;

          return (
            <div class="rounded-lg border border-border-subtle bg-bg-deep overflow-hidden my-2 shadow-sm">
              <div class="px-2.5 py-1 bg-bg-elevated border-b border-border-subtle flex items-center justify-between text-[10px] text-text-muted">
                <span class="font-mono uppercase font-semibold text-accent-text">{block.lang}</span>
                <div class="flex items-center gap-1.5 font-sans">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(block.codeBody);
                      props.onSetCopiedCodeId(codeId);
                      setTimeout(() => props.onSetCopiedCodeId(null), 1500);
                    }}
                    class="px-1.5 py-0.5 rounded bg-bg-hover hover:bg-border-strong text-text-primary transition-colors cursor-pointer"
                  >
                    {props.copiedCodeId === codeId ? "Copied" : "Copy"}
                  </button>
                  <Show when={isCodeApplyable}>
                    <button
                      type="button"
                      onClick={() => {
                        props.onApplyCode(block.codeBody, "Applied code snippet from Flash");
                        props.onSetAppliedCodeId(codeId);
                        setTimeout(() => props.onSetAppliedCodeId(null), 2000);
                      }}
                      class="px-2 py-0.5 rounded bg-bg-hover hover:bg-border-strong text-text-primary transition-colors cursor-pointer font-medium"
                    >
                      {props.appliedCodeId === codeId ? "Applied!" : "Apply"}
                    </button>
                  </Show>
                </div>
              </div>
              <pre class="p-2.5 text-[11px] font-mono text-text-secondary overflow-x-auto no-scrollbar whitespace-pre leading-relaxed">
                {block.codeBody}
              </pre>
            </div>
          );
        }
        return formatMarkdownText(part);
      }}
    </For>
  );
};

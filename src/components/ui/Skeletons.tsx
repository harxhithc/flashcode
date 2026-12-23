import { Component, For } from "solid-js";

export interface SkeletonBarProps {
  class?: string;
}

export const SkeletonBar: Component<SkeletonBarProps> = (props) => (
  <div class={`rounded skeleton-shimmer ${props.class || "h-3 w-full"}`} aria-hidden="true" />
);

const BoardGridSkeleton: Component<{ count?: number }> = (props) => {
  const items = () => Array.from({ length: props.count ?? 12 });
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading boards"
      class="grid grid-cols-1 md:grid-cols-2 gap-1.5"
    >
      <For each={items()}>
        {(_, idx) => (
          <div class="px-3 py-2 rounded-lg border border-border-subtle bg-bg-elevated/80 flex items-center justify-between">
            <SkeletonBar class={`h-3.5 ${idx() % 3 === 0 ? "w-40" : idx() % 2 === 0 ? "w-32" : "w-44"}`} />
            <SkeletonBar class="h-4 w-14 rounded" />
          </div>
        )}
      </For>
    </div>
  );
};

export const PortListSkeleton: Component<{ count?: number }> = (props) => {
  const items = () => Array.from({ length: props.count ?? 2 });
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Scanning serial ports"
      class="space-y-1.5"
    >
      <For each={items()}>
        {() => (
          <div class="p-3 rounded-lg border border-border-subtle bg-bg-surface flex items-center justify-between">
            <div class="space-y-1.5 flex-1">
              <div class="flex items-center gap-2">
                <SkeletonBar class="w-2 h-2 rounded-full" />
                <SkeletonBar class="h-3.5 w-28" />
              </div>
              <SkeletonBar class="h-2.5 w-44 ml-4" />
            </div>
            <SkeletonBar class="h-4 w-4 rounded-full" />
          </div>
        )}
      </For>
    </div>
  );
};

export const ExamplesAccordionSkeleton: Component<{ count?: number }> = (props) => {
  const items = () => Array.from({ length: props.count ?? 6 });
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Scanning examples"
      class="space-y-2"
    >
      <For each={items()}>
        {(_, idx) => (
          <div class="border border-border-subtle rounded bg-bg-surface px-2.5 py-2 flex items-center justify-between">
            <div class="flex items-center gap-2">
              <SkeletonBar class="w-3 h-3 rounded-xs" />
              <SkeletonBar class={`h-3 ${idx() % 2 === 0 ? "w-28" : "w-36"}`} />
            </div>
            <SkeletonBar class="h-2.5 w-6" />
          </div>
        )}
      </For>
    </div>
  );
};

export const SketchbookListSkeleton: Component<{ count?: number }> = (props) => {
  const items = () => Array.from({ length: props.count ?? 4 });
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading sketchbook"
      class="space-y-1 mt-1"
    >
      <For each={items()}>
        {(_, idx) => (
          <div class="px-2.5 py-1.5 rounded flex items-center justify-between">
            <div class="flex items-center gap-2">
              <SkeletonBar class="w-3.5 h-3.5 rounded-xs" />
              <SkeletonBar class={`h-3 ${idx() % 2 === 0 ? "w-24" : "w-32"}`} />
            </div>
            <SkeletonBar class="h-2.5 w-10" />
          </div>
        )}
      </For>
    </div>
  );
};

export const DrawerSkeleton: Component<{
  side?: "left" | "right";
  widthClass?: string;
  label?: string;
}> = (props) => {
  const isRight = () => props.side === "right";
  const rows = [1, 2, 3, 4, 5, 6];
  return (
    <aside
      role="status"
      aria-busy="true"
      aria-label={props.label || "Loading panel"}
      class={`${props.widthClass || "w-72"} bg-bg-surface ${
        isRight() ? "border-l" : "border-r"
      } border-border-subtle flex flex-col select-none z-20 shrink-0 h-full`}
    >
      <div class="h-9 px-3 border-b border-border-subtle flex items-center justify-between bg-bg-elevated">
        <SkeletonBar class="h-3.5 w-28" />
        <div class="flex items-center gap-1.5">
          <SkeletonBar class="h-4 w-4 rounded" />
          <SkeletonBar class="h-4 w-4 rounded" />
        </div>
      </div>
      <div class="p-3 space-y-2.5 flex-1">
        <SkeletonBar class="h-7 w-full rounded-md" />
        <For each={rows}>
          {(i) => (
            <div class="flex items-center justify-between py-1">
              <SkeletonBar class={`h-3.5 ${i % 2 === 0 ? "w-3/4" : "w-1/2"}`} />
              <SkeletonBar class="h-3 w-8" />
            </div>
          )}
        </For>
      </div>
    </aside>
  );
};

export const ModalShellSkeleton: Component<{
  size?: "md" | "lg";
  label?: string;
}> = (props) => {
  const isLarge = () => props.size === "lg";
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={props.label || "Loading dialog"}
      class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
    >
      <div
        class={`bg-bg-surface border border-border-subtle w-full ${
          isLarge() ? "max-w-4xl h-[85vh]" : "max-w-md"
        } rounded-xl flex flex-col shadow-2xl overflow-hidden`}
      >
        <div class="h-12 px-4 border-b border-border-subtle flex items-center justify-between bg-bg-canvas">
          <SkeletonBar class="h-4 w-36" />
          <SkeletonBar class="h-5 w-5 rounded" />
        </div>
        <div class="p-4 space-y-3 flex-1">
          <ShowFallbackRows large={isLarge()} />
        </div>
      </div>
    </div>
  );
};

const ShowFallbackRows: Component<{ large: boolean }> = (props) =>
  props.large ? <BoardGridSkeleton count={10} /> : <PortListSkeleton count={3} />;

export const ProvidersSkeleton: Component = () => (
  <div role="status" aria-busy="true" aria-label="Loading AI providers" class="space-y-3">
    <div class="grid grid-cols-2 gap-2">
      <For each={[1, 2, 3, 4, 5, 6]}>
        {() => (
          <div class="px-3 py-2 rounded-lg border border-border-subtle bg-bg-elevated min-h-[50px] flex flex-col justify-between">
            <SkeletonBar class="h-3.5 w-24" />
            <SkeletonBar class="h-2.5 w-16" />
          </div>
        )}
      </For>
    </div>
    <div class="rounded-lg bg-bg-elevated border border-border-subtle p-3 space-y-2.5">
      <SkeletonBar class="h-4 w-32" />
      <SkeletonBar class="h-8 w-full rounded-lg" />
      <SkeletonBar class="h-8 w-full rounded-lg" />
    </div>
  </div>
);

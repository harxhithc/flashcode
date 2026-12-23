import { Component } from "solid-js";

export interface LibraryManualTabProps {
  manualName: string;
  onManualNameChange: (value: string) => void;
  manualZipPath: string;
  onManualZipPathChange: (value: string) => void;
  manualGitUrl: string;
  onManualGitUrlChange: (value: string) => void;
  isManualBusy: boolean;
  onSubmit: (kind: "name" | "zip" | "git", e: Event) => void;
}

export const LibraryManualTab: Component<LibraryManualTabProps> = (props) => (
  <div class="p-3 space-y-4 text-xs">
    <form onSubmit={(e) => props.onSubmit("name", e)} class="space-y-1.5">
      <label class="text-[11px] text-text-muted font-medium block">Install by Exact Name</label>
      <div class="flex gap-1.5">
        <input
          type="text"
          value={props.manualName}
          onInput={(e) => props.onManualNameChange(e.currentTarget.value)}
          placeholder="e.g. ArduinoJson"
          class="flex-1 px-2.5 py-1.5 rounded-md bg-bg-canvas border border-border-subtle hover:border-border-strong text-xs text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
        />
        <button
          type="submit"
          disabled={props.isManualBusy || !props.manualName.trim()}
          class="px-2.5 py-1.5 rounded bg-accent text-accent-fg font-semibold text-xs disabled:opacity-40 cursor-pointer"
        >
          Install
        </button>
      </div>
    </form>

    <form onSubmit={(e) => props.onSubmit("zip", e)} class="space-y-1.5">
      <label class="text-[11px] text-text-muted font-medium block">
        Install from Local .ZIP Path
      </label>
      <div class="flex gap-1.5">
        <input
          type="text"
          value={props.manualZipPath}
          onInput={(e) => props.onManualZipPathChange(e.currentTarget.value)}
          placeholder="/path/to/library.zip"
          class="flex-1 px-2.5 py-1.5 rounded-md bg-bg-canvas border border-border-subtle hover:border-border-strong text-xs font-mono text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
        />
        <button
          type="submit"
          disabled={props.isManualBusy || !props.manualZipPath.trim()}
          class="px-2.5 py-1.5 rounded-md bg-bg-hover hover:bg-border-strong text-text-primary text-xs disabled:opacity-40 cursor-pointer"
        >
          Add
        </button>
      </div>
    </form>

    <form onSubmit={(e) => props.onSubmit("git", e)} class="space-y-1.5">
      <label class="text-[11px] text-text-muted font-medium block">Install from Git URL</label>
      <div class="flex gap-1.5">
        <input
          type="url"
          value={props.manualGitUrl}
          onInput={(e) => props.onManualGitUrlChange(e.currentTarget.value)}
          placeholder="https://github.com/user/repo.git"
          class="flex-1 px-2.5 py-1.5 rounded-md bg-bg-canvas border border-border-subtle hover:border-border-strong text-xs font-mono text-text-primary placeholder:text-text-placeholder focus:outline-none focus:border-accent transition-colors"
        />
        <button
          type="submit"
          disabled={props.isManualBusy || !props.manualGitUrl.trim()}
          class="px-2.5 py-1.5 rounded bg-bg-hover hover:bg-border-strong text-white text-xs disabled:opacity-40 cursor-pointer"
        >
          Clone
        </button>
      </div>
    </form>
  </div>
);

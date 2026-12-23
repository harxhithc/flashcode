import { invokeCommand, listenEvent, isTauri, getCurrentWindowLabel } from "./ipc.ts";
import { logger } from "./logger.ts";
import type * as MonacoApi from "monaco-editor/esm/vs/editor/editor.api";
import {
  type LspCompletionItem,
  type LspDiagnostic,
  type LspHover,
  type LspLocation,
  buildJsonRpcNotification,
  buildJsonRpcRequest,
  lspCompletionItemToMonaco,
  lspDiagnosticToMarker,
  lspHoverToMonaco,
  lspRangeToMonaco,
  pathToFileUri,
} from "./lspProtocol.ts";

export type LspStatus = "idle" | "ready" | "missing";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

class ClangdLspClient {
  private nextId = 1;
  private status: LspStatus = "idle";
  private workspaceDir = "";
  private compileCommandsDir = "";
  private unlisten: (() => void) | null = null;
  private pending = new Map<number, PendingRequest>();
  private openDocs = new Map<string, number>();
  private diagnosticsListeners = new Set<(uri: string, diagnostics: LspDiagnostic[]) => void>();
  private startPromise: Promise<LspStatus> | null = null;

  getStatus(): LspStatus {
    return this.status;
  }

  onDiagnostics(cb: (uri: string, diagnostics: LspDiagnostic[]) => void): () => void {
    this.diagnosticsListeners.add(cb);
    return () => this.diagnosticsListeners.delete(cb);
  }

  async start(workspaceDir: string, compileCommandsDir?: string | null): Promise<LspStatus> {
    if (!isTauri()) {
      this.status = "missing";
      return "missing";
    }

    const nextDbDir = compileCommandsDir?.trim() || "";
    if (
      this.status === "ready" &&
      this.workspaceDir === workspaceDir &&
      this.compileCommandsDir === nextDbDir
    ) {
      return "ready";
    }

    if (this.startPromise) {
      await this.startPromise;
      if (
        this.status === "ready" &&
        this.workspaceDir === workspaceDir &&
        this.compileCommandsDir === nextDbDir
      ) {
        return "ready";
      }
    }

    this.startPromise = this.doStart(workspaceDir, nextDbDir).finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async doStart(workspaceDir: string, compileCommandsDir: string): Promise<LspStatus> {
    await this.stop();
    this.workspaceDir = workspaceDir;
    this.compileCommandsDir = compileCommandsDir;

    const windowLabel = getCurrentWindowLabel();
    try {
      this.unlisten = await listenEvent<string>(`lsp-message-${windowLabel}`, (raw) => {
        this.handleIncomingMessage(raw);
      });

      const started = await invokeCommand<boolean>("lsp_start", {
        windowLabel,
        workspaceDir,
        compileCommandsDir: compileCommandsDir || null,
      });

      if (!started) {
        this.status = "missing";
        if (this.unlisten) {
          this.unlisten();
          this.unlisten = null;
        }
        return "missing";
      }

      await this.sendRequest("initialize", {
        processId: null,
        rootUri: workspaceDir ? pathToFileUri(workspaceDir) : null,
        capabilities: {
          textDocument: {
            synchronization: {
              dynamicRegistration: false,
              didSave: true,
            },
            completion: {
              completionItem: {
                snippetSupport: false,
                documentationFormat: ["markdown", "plaintext"],
              },
            },
            hover: {
              contentFormat: ["markdown", "plaintext"],
            },
            definition: {
              linkSupport: false,
            },
            publishDiagnostics: {
              relatedInformation: true,
            },
          },
        },
      });

      await this.sendNotification("initialized", {});
      this.status = "ready";
      return "ready";
    } catch (e: unknown) {
      logger.warn("lsp", "Failed to start clangd LSP", e);
      this.status = "missing";
      return "missing";
    }
  }

  async stop(): Promise<void> {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(new Error("LSP stopped"));
      this.pending.delete(id);
    }
    this.openDocs.clear();

    if (this.unlisten) {
      this.unlisten();
      this.unlisten = null;
    }

    if (isTauri() && this.status === "ready") {
      try {
        await invokeCommand("lsp_stop", { windowLabel: getCurrentWindowLabel() });
      } catch (err: unknown) {
        logger.debug("lsp", "lsp_stop failed during teardown", err);
      }
    }
    this.workspaceDir = "";
    this.compileCommandsDir = "";
    this.status = "idle";
  }

  private handleIncomingMessage(raw: string) {
    try {
      const msg = JSON.parse(raw);
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const req = this.pending.get(msg.id);
        if (!req) return;
        this.pending.delete(msg.id);
        clearTimeout(req.timer);
        if (msg.error) {
          req.reject(new Error(msg.error.message || "LSP error"));
        } else {
          req.resolve(msg.result);
        }
        return;
      }

      if (msg.method === "textDocument/publishDiagnostics" && msg.params?.uri) {
        const uri: string = msg.params.uri;
        const diagnostics: LspDiagnostic[] = msg.params.diagnostics || [];
        for (const cb of this.diagnosticsListeners) {
          cb(uri, diagnostics);
        }
      }
    } catch (e: unknown) {
      logger.warn("lsp", "Malformed LSP message", e);
    }
  }

  private async sendPayload(payload: string): Promise<void> {
    if (!isTauri()) return;
    await invokeCommand("lsp_send_message", {
      windowLabel: getCurrentWindowLabel(),
      jsonRpcPayload: payload,
    });
  }

  private sendRequest<T = unknown>(method: string, params: unknown, timeoutMs = 4000): Promise<T> {
    const id = this.nextId++;
    const payload = buildJsonRpcRequest(id, method, params);

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request '${method}' timed out`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });
      this.sendPayload(payload).catch((err) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      });
    });
  }

  private async sendNotification(method: string, params: unknown): Promise<void> {
    const payload = buildJsonRpcNotification(method, params);
    await this.sendPayload(payload);
  }

  async syncDocument(uri: string, text: string): Promise<void> {
    if (this.status !== "ready") return;
    const prevVersion = this.openDocs.get(uri);
    if (prevVersion === undefined) {
      this.openDocs.set(uri, 1);
      await this.sendNotification("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: "cpp",
          version: 1,
          text,
        },
      });
    } else {
      const nextVersion = prevVersion + 1;
      this.openDocs.set(uri, nextVersion);
      await this.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: nextVersion },
        contentChanges: [{ text }],
      });
    }
  }

  async closeDocument(uri: string): Promise<void> {
    if (this.status !== "ready" || !this.openDocs.has(uri)) return;
    this.openDocs.delete(uri);
    await this.sendNotification("textDocument/didClose", {
      textDocument: { uri },
    });
  }

  async requestCompletion(
    uri: string,
    line: number,
    character: number
  ): Promise<LspCompletionItem[]> {
    if (this.status !== "ready") return [];
    try {
      const res = await this.sendRequest<LspCompletionItem[] | { items?: LspCompletionItem[] } | null>(
        "textDocument/completion",
        {
          textDocument: { uri },
          position: { line, character },
        }
      );
      if (!res) return [];
      return Array.isArray(res) ? res : res.items || [];
    } catch {
      return [];
    }
  }

  async requestHover(uri: string, line: number, character: number): Promise<LspHover | null> {
    if (this.status !== "ready") return null;
    try {
      return await this.sendRequest<LspHover | null>("textDocument/hover", {
        textDocument: { uri },
        position: { line, character },
      });
    } catch {
      return null;
    }
  }

  async requestDefinition(
    uri: string,
    line: number,
    character: number
  ): Promise<LspLocation | LspLocation[] | null> {
    if (this.status !== "ready") return null;
    try {
      return await this.sendRequest<LspLocation | LspLocation[] | null>(
        "textDocument/definition",
        {
          textDocument: { uri },
          position: { line, character },
        }
      );
    } catch {
      return null;
    }
  }
}

export const lspClient = new ClangdLspClient();

/**
 * Registers Monaco completion, hover, definition, and diagnostics handlers wired to `clangd`.
 * Leaves `registerInlineCompletionsProvider` untouched so AI ghost-text works alongside clangd.
 */
export function registerMonacoLspProviders(
  monacoNs: typeof MonacoApi,
  editorInstance: MonacoApi.editor.IStandaloneCodeEditor,
  getActiveUri: () => string | null
): () => void {
  const disposables: MonacoApi.IDisposable[] = [];

  const unsubDiag = lspClient.onDiagnostics((uri, diagnostics) => {
    const activeUri = getActiveUri();
    const model = editorInstance.getModel();
    if (!model || !activeUri || uri !== activeUri) return;
    const markers = diagnostics.map((d) => ({
      ...lspDiagnosticToMarker(d),
      severity: d.severity === 1 ? monacoNs.MarkerSeverity.Error : monacoNs.MarkerSeverity.Warning,
    }));
    monacoNs.editor.setModelMarkers(model, "clangd", markers);
  });

  disposables.push(
    monacoNs.languages.registerCompletionItemProvider("cpp", {
      triggerCharacters: [".", ">", ":", "#"],
      provideCompletionItems: async (
        model: MonacoApi.editor.ITextModel,
        position: MonacoApi.Position
      ) => {
        const uri = getActiveUri();
        if (!uri || lspClient.getStatus() !== "ready") {
          return { suggestions: [] };
        }
        const word = model.getWordUntilPosition(position);
        const defaultRange = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };
        const items = await lspClient.requestCompletion(
          uri,
          position.lineNumber - 1,
          position.column - 1
        );
        return {
          suggestions: items.map((item) => lspCompletionItemToMonaco(item, defaultRange)),
        };
      },
    })
  );

  disposables.push(
    monacoNs.languages.registerHoverProvider("cpp", {
      provideHover: async (
        _model: MonacoApi.editor.ITextModel,
        position: MonacoApi.Position
      ) => {
        const uri = getActiveUri();
        if (!uri || lspClient.getStatus() !== "ready") return null;
        const hover = await lspClient.requestHover(
          uri,
          position.lineNumber - 1,
          position.column - 1
        );
        return lspHoverToMonaco(hover);
      },
    })
  );

  disposables.push(
    monacoNs.languages.registerDefinitionProvider("cpp", {
      provideDefinition: async (
        _model: MonacoApi.editor.ITextModel,
        position: MonacoApi.Position
      ) => {
        const uri = getActiveUri();
        if (!uri || lspClient.getStatus() !== "ready") return null;
        const result = await lspClient.requestDefinition(
          uri,
          position.lineNumber - 1,
          position.column - 1
        );
        if (!result) return null;
        const locs = Array.isArray(result) ? result : [result];
        return locs.map((loc) => ({
          uri: monacoNs.Uri.parse(loc.uri),
          range: lspRangeToMonaco(loc.range),
        }));
      },
    })
  );

  return () => {
    unsubDiag();
    for (const d of disposables) {
      d.dispose();
    }
  };
}

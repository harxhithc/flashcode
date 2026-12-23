export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  code?: string | number;
  source?: string;
  message: string;
}

export interface LspCompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | { kind?: string; value: string };
  insertText?: string;
  filterText?: string;
  sortText?: string;
  textEdit?: {
    range: LspRange;
    newText: string;
  };
}

export interface LspHover {
  contents:
    | string
    | { language?: string; value: string }
    | Array<string | { language?: string; value: string }>;
  range?: LspRange;
}

export interface LspLocation {
  uri: string;
  range: LspRange;
}

export interface MonacoMarkerData {
  severity: number;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
  message: string;
  source: string;
}

export function pathToFileUri(filePath: string): string {
  const normalized = filePath
    .replace(/\\/g, "/")
    .replace(/^\/\/\?\/UNC\//i, "//")
    .replace(/^\/\/\?\//, "");
  if (normalized.startsWith("file://")) return normalized;
  const encodePath = (p: string) =>
    encodeURI(p).replace(/#/g, "%23").replace(/\?/g, "%3F");
  if (/^[A-Za-z]:\//.test(normalized)) {
    return `file:///${encodePath(normalized)}`;
  }
  const withLeadingSlash = normalized.startsWith("/") ? normalized : `/${normalized}`;
  return `file://${encodePath(withLeadingSlash)}`;
}

export function fileUriToPath(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  let path = decodeURI(uri.slice("file://".length));
  if (/^\/[A-Za-z]:\//.test(path)) {
    path = path.slice(1);
  }
  return path;
}

export function buildJsonRpcRequest(id: number, method: string, params: unknown): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method,
    params,
  });
}

export function buildJsonRpcNotification(method: string, params: unknown): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    method,
    params,
  });
}

/** Maps LSP DiagnosticSeverity (1..4) to Monaco MarkerSeverity (8, 4, 2, 1). */
export function lspSeverityToMonaco(severity?: number): number {
  switch (severity) {
    case 1:
      return 8; // Error
    case 2:
      return 4; // Warning
    case 3:
      return 2; // Info
    case 4:
      return 1; // Hint
    default:
      return 8;
  }
}

export function lspDiagnosticToMarker(diag: LspDiagnostic): MonacoMarkerData {
  return {
    severity: lspSeverityToMonaco(diag.severity),
    startLineNumber: diag.range.start.line + 1,
    startColumn: diag.range.start.character + 1,
    endLineNumber: diag.range.end.line + 1,
    endColumn: Math.max(diag.range.end.character + 1, diag.range.start.character + 2),
    message: diag.message,
    source: diag.source || "clangd",
  };
}

export function lspRangeToMonaco(range: LspRange) {
  return {
    startLineNumber: range.start.line + 1,
    startColumn: range.start.character + 1,
    endLineNumber: range.end.line + 1,
    endColumn: range.end.character + 1,
  };
}

/** Maps LSP CompletionItemKind to Monaco CompletionItemKind numeric values. */
export function lspCompletionKindToMonaco(kind?: number): number {
  switch (kind) {
    case 2:
      return 0; // Method
    case 3:
      return 1; // Function
    case 4:
      return 2; // Constructor
    case 5:
      return 3; // Field
    case 6:
      return 4; // Variable
    case 7:
      return 5; // Class
    case 8:
      return 7; // Interface
    case 9:
      return 8; // Module
    case 10:
      return 9; // Property
    case 12:
      return 11; // Value
    case 13:
      return 12; // Enum
    case 14:
      return 17; // Keyword
    case 15:
      return 27; // Snippet
    case 21:
      return 14; // Constant
    case 22:
      return 6; // Struct
    default:
      return 18; // Text
  }
}

export interface MonacoRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export function lspCompletionItemToMonaco(item: LspCompletionItem, defaultRange: MonacoRange) {
  const doc =
    typeof item.documentation === "string"
      ? item.documentation
      : item.documentation?.value;

  return {
    label: item.label,
    kind: lspCompletionKindToMonaco(item.kind),
    ...(item.detail !== undefined ? { detail: item.detail } : {}),
    ...(doc ? { documentation: { value: doc } } : {}),
    insertText: item.textEdit?.newText || item.insertText || item.label,
    ...(item.filterText !== undefined ? { filterText: item.filterText } : {}),
    ...(item.sortText !== undefined ? { sortText: item.sortText } : {}),
    range: item.textEdit ? lspRangeToMonaco(item.textEdit.range) : defaultRange,
  };
}

export function lspHoverToMonaco(hover: LspHover | null) {
  if (!hover || !hover.contents) return null;

  const parts = Array.isArray(hover.contents) ? hover.contents : [hover.contents];
  const contents = parts
    .map((part) => {
      if (typeof part === "string") {
        return { value: part };
      }
      if (part.language) {
        return { value: `\`\`\`${part.language}\n${part.value}\n\`\`\`` };
      }
      return { value: part.value || "" };
    })
    .filter((c) => c.value.trim().length > 0);

  if (contents.length === 0) return null;
  return {
    contents,
    ...(hover.range ? { range: lspRangeToMonaco(hover.range) } : {}),
  };
}

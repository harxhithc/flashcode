export type AutonomyMode = "plan" | "review" | "auto";

export interface AiChatImage {
  mimeType: string;
  dataUri: string;
}

export interface AiChatPayloadMessage {
  role: string;
  content: string;
  images?: AiChatImage[];
}

export type AiThinkingMode = "off" | "low" | "medium" | "high" | "auto";

export interface ChatFlashOptions {
  attachmentContext?: string | undefined;
  images?: AiChatImage[] | undefined;
  signal?: AbortSignal | undefined;
  activeFileName?: string | undefined;
  files?: { name: string; content: string }[] | undefined;
  thinkingMode?: AiThinkingMode | undefined;
}

export interface AiToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  extraContent?: Record<string, unknown> | undefined;
}

export interface AgentToolMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: AiChatImage[];
  toolCalls?: AiToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolResultEnvelope {
  ok: boolean;
  summary: string;
  data: Record<string, unknown>;
  next?: string | undefined;
}

export interface ToolExecutionResult {
  toolName: string;
  success: boolean;
  output: Record<string, unknown>;
  error?: string;
  elapsedMs: number;
  envelope?: ToolResultEnvelope | undefined;
}

export interface AiTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens?: number | undefined;
  cacheCreationTokens?: number | undefined;
}

export interface AiToolChatResult {
  ok: boolean;
  reply?: string | undefined;
  toolCalls?: AiToolCall[] | undefined;
  providerName?: string | undefined;
  providerId?: string | undefined;
  model?: string | undefined;
  error?: string | undefined;
  isQuotaExceeded?: boolean | undefined;
  blockedByPolicy?: boolean | undefined;
  autoSwitchedFrom?: string | undefined;
  usage?: AiTokenUsage | undefined;
  ttftMs?: number | undefined;
  totalMs?: number | undefined;
}

export interface DiagnosticContextLine {
  line: number;
  text: string;
  isTarget: boolean;
}

export interface CompilerDiagnostic {
  severity: "error" | "warning" | "note";
  file: string;
  absPath?: string;
  line: number;
  column?: number;
  message: string;
  code?: string;
  sourceLine?: string;
  contextLines?: DiagnosticContextLine[];
  notes?: string[];
}

export interface UsedLibraryInfo {
  name: string;
  version?: string;
  path?: string;
  header?: string;
}

export interface DiagnosticReport {
  success: boolean;
  rawErrorCount: number;
  rawWarningCount: number;
  diagnostics: CompilerDiagnostic[];
  usedLibraries?: UsedLibraryInfo[];
  includeChains?: string[];
  summary: string;
}

/**
 * Durable last-compile snapshot persisted per workspace by the Rust toolchain.
 * Survives agent runs and app restarts so a failure is never silently lost.
 */
export interface CompileStateSnapshot {
  sketchDir: string;
  fqbn: string;
  success: boolean;
  source: string;
  updatedAtMs: number;
  elapsedMs: number;
  report: DiagnosticReport;
  stdoutTail: string;
  stderrTail: string;
}

export interface ResolvedInclude {
  header: string;
  resolvedLibrary?: string;
  version?: string;
  installDir?: string;
  headerPath?: string;
}

export interface ResolvedSymbol {
  symbol: string;
  library?: string;
  version?: string;
  header: string;
  absPath: string;
  line: number;
  declaration: string;
  docsExcerpt?: string;
}

export interface FailingSourceRange {
  file: string;
  startLine: number;
  endLine: number;
  lines: DiagnosticContextLine[];
}

export interface DependentTypeField {
  name: string;
  fieldType: string;
  defaultValue?: string;
}

export interface MacroDefinitionHint {
  name: string;
  value: string;
  header: string;
  line: number;
}

export interface DependentTypeDef {
  name: string;
  library?: string;
  header: string;
  line: number;
  definition: string;
  fields?: DependentTypeField[];
  macroDefinitions?: MacroDefinitionHint[];
}

export interface SymbolReplacementCandidate {
  symbol: string;
  header: string;
  line: number;
  declaration: string;
  docsExcerpt?: string;
  score: number;
}

export interface SymbolReplacementHint {
  className?: string;
  removedSymbol: string;
  suggestions: SymbolReplacementCandidate[];
}

export interface ExampleSnippet {
  library: string;
  file: string;
  startLine: number;
  endLine: number;
  matchedSymbols?: string[];
  snippet: string;
}

export interface ContextPack {
  tokenBudget: number;
  estimatedTokens: number;
  includedSections?: string[];
  omittedSections?: string[];
  diagnostics?: CompilerDiagnostic[];
  sourceRanges?: FailingSourceRange[];
  apiSignatures?: ResolvedSymbol[];
  dependentTypes?: DependentTypeDef[];
  replacementHints?: SymbolReplacementHint[];
  exampleSnippets?: ExampleSnippet[];
  libraries?: UsedLibraryInfo[];
  includes?: ResolvedInclude[];
}

export interface RepairContext {
  boardFqbn?: string;
  report: DiagnosticReport;
  includes?: ResolvedInclude[];
  symbols?: ResolvedSymbol[];
  libraries?: UsedLibraryInfo[];
  contextPack?: ContextPack;
  promptContext: string;
}

export interface AgentTraceEvent {
  timestampMs: number;
  runId: string;
  step: number;
  eventType: string;
  provider?: string | undefined;
  model?: string | undefined;
  toolName?: string | undefined;
  argsSummary?: string | undefined;
  resultSummary?: string | undefined;
  durationMs?: number | undefined;
  error?: string | undefined;
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
  cachedTokens?: number | undefined;
  cacheCreationTokens?: number | undefined;
  ttftMs?: number | undefined;
  thinkingMode?: string | undefined;
  tokensPerSecX10?: number | undefined;
}

export interface AgentTraceSummary {
  runId: string;
  modifiedMs: number;
  eventCount: number;
  sizeBytes: number;
}

export interface TestProviderResult {
  success: boolean;
  latencyMs?: number;
  message?: string;
  error?: string;
}

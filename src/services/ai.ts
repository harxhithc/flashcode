export type {
  AIProviderOptions,
  OpenRouterDataCollection,
  OpenRouterProviderSort,
  TopModelItem,
  AIProviderPreset,
  SavedAIProvider,
  AIConfigResponse,
} from "./aiConfigStore.ts";
export { serializeKeys, parseStoredKeys } from "./aiSecrets.ts";
export {
  migrateLegacyKeysToKeychain,
  getAIConfig,
  saveAIProvider,
  removeAIProviderKey,
  setActiveAIProvider,
  deleteAIProvider,
  setAIAutoFailover,
} from "./aiConfigStore.ts";

export type { ModelCapabilityProfile, ProtocolFamily, RateLimitProfile, SchemaComplexityLimit, ThinkingControlDialect, ToolDialect } from "./providerAdapters/types.ts";
export type { ProviderLocality } from "./aiRetryHelper.ts";
export type { RankedFailoverResult } from "./providerAdapters/failover.ts";
export type { ValidatedChatPayloadInput } from "./providerAdapters/validation.ts";
export {
  canFailoverBetween,
  getProviderLocality,
  isLocalAiEndpoint,
} from "./aiRetryHelper.ts";
export { canProviderAcceptTranscript } from "./providerAdapters/budget.ts";
export {
  estimateTranscriptTokens,
  transcriptHasImages,
  transcriptHasToolHistory,
} from "./providerAdapters/transcript.ts";
export { getModelCapabilityProfile } from "./providerAdapters/capabilities.ts";
export { isHybridThinkingModel, isOpenRouterEndpoint } from "./providerAdapters/detection.ts";
export {
  isKnownCloudPreset,
  isUnknownOrLocalBackup,
  rankFailoverCandidates,
  sortProvidersByCapability,
} from "./providerAdapters/failover.ts";
export { selectCompatibleSwitchTargets } from "./providerAdapters/switchTargets.ts";
export { selectCompatibleToolsForCapability } from "./providerAdapters/toolSelection.ts";
export { validateChatPayloadBeforeSend } from "./providerAdapters/validation.ts";

export type {
  AgentToolMessage,
  AgentTraceEvent,
  AgentTraceSummary,
  AiThinkingMode,
  AiTokenUsage,
  AiToolCall,
  AiToolChatResult,
  ChatFlashOptions,
  CompileStateSnapshot,
  CompilerDiagnostic,
  ContextPack,
  DependentTypeDef,
  DependentTypeField,
  DiagnosticContextLine,
  DiagnosticReport,
  ExampleSnippet,
  FailingSourceRange,
  MacroDefinitionHint,
  RepairContext,
  ResolvedInclude,
  ResolvedSymbol,
  SymbolReplacementCandidate,
  SymbolReplacementHint,
  TestProviderResult,
  ToolExecutionResult,
  ToolResultEnvelope,
  UsedLibraryInfo,
} from "./ai/types.ts";

export { aiTranslateError } from "./ai/errors.ts";
export type { PullModelsResult } from "./ai/providerConfig.ts";
export { pullAIModels, testAIProvider } from "./ai/providerConfig.ts";
export type { ActiveModelProfileResolution } from "./ai/modelProfile.ts";
export { resolveActiveModelProfile } from "./ai/modelProfile.ts";
export { chatWithFlash } from "./ai/chat.ts";
export {
  buildRepairContext,
  executeAgentTool,
  getLastCompileState,
} from "./ai/repair.ts";
export {
  checkBackupProviderHealth,
  clearBackupHealthCacheForTests,
} from "./ai/backupHealth.ts";
export {
  appendAgentTraceEvent,
  listAgentTraces,
  readAgentTrace,
} from "./ai/traces.ts";
export { chatWithFlashTools } from "./ai/chatTools/request.ts";

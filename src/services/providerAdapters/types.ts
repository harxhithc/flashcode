// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

export type ProtocolFamily = "openai" | "anthropic" | "ollama";

export type ToolDialect =
  | "openai"
  | "anthropic"
  | "gemini_openai"
  | "groq_harmony"
  | "ollama"
  | "vllm"
  | "none";

export type SchemaComplexityLimit = "full" | "standard" | "simple";

export type RateLimitProfile = "free_fast" | "free_standard" | "standard";

export type ThinkingControlDialect =
  | "openai_reasoning_effort"
  | "chat_template_enable_thinking"
  | "ollama_think_flag"
  | "anthropic_thinking"
  | "none";

export interface ModelCapabilityProfile {
  protocolFamily: ProtocolFamily;
  toolDialect: ToolDialect;
  requiresToolResultName: boolean;
  maxTools: number;
  schemaComplexity: SchemaComplexityLimit;
  supportsNativeTools: boolean;
  supportsVision: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  smallModelMode: boolean;
  supportsReasoningEffort: boolean;
  supportsThinkingToggle: boolean;
  thinkingControlDialect: ThinkingControlDialect;
  rateLimitProfile: RateLimitProfile;
}

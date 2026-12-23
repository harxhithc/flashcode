// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

import { computeDiagnosticsHash } from "./hashing.ts";
import { describeSemanticLookup } from "./semanticLookup.ts";
import { evaluateToolOutput } from "./trackerEval.ts";
import type {
  AgentProgressMetrics,
  CompileState,
  ToolEvaluationResult,
} from "./types.ts";

export class AgentProgressTracker {
  private readonly evidence = new Map<string, string>();
  private readonly semanticScopes = new Map<string, Set<"workspace" | "libraries" | "all">>();
  private readonly filesChangedList: string[] = [];
  private readonly filesChangedSet = new Set<string>();
  private latestDiagnostics: string[] = [];
  private lastDiagHash: string | undefined;
  private seededDiagnosticOnly = false;
  private compileStateValue: CompileState = "not_run";
  private noEvidenceStreakValue = 0;
  private repeatedSemanticCountValue = 0;
  private unchangedDiagCountValue = 0;
  private fileEditVersion = 0;

  get noEvidenceStreak(): number {
    return this.noEvidenceStreakValue;
  }

  get repeatedSemanticCallCount(): number {
    return this.repeatedSemanticCountValue;
  }

  get unchangedDiagnosticCount(): number {
    return this.unchangedDiagCountValue;
  }

  get filesChanged(): string[] {
    return [...this.filesChangedList];
  }

  get compileState(): CompileState {
    return this.compileStateValue;
  }

  get diagnostics(): string[] {
    return [...this.latestDiagnostics];
  }

  get editVersion(): number {
    return this.fileEditVersion;
  }

  /**
   * Seeds initial compiler diagnostics extracted from pasted errors or preflight
   * context without counting that initial prompt against unchanged compile checks.
   */
  seedInitialDiagnostics(
    diagnostics: Array<{ file?: string | undefined; line?: number | undefined; message: string }>
  ): void {
    if (
      diagnostics.length === 0 ||
      this.compileStateValue !== "not_run" ||
      this.latestDiagnostics.length > 0
    ) {
      return;
    }
    const computed = computeDiagnosticsHash(
      diagnostics.map((d) => ({
        severity: "error",
        ...(d.file ? { file: d.file } : {}),
        ...(typeof d.line === "number" ? { line: d.line } : {}),
        message: d.message,
      })),
      undefined,
      false
    );
    if (computed.lines.length === 0) return;
    this.latestDiagnostics = computed.lines;
    this.compileStateValue = "failed";
    this.lastDiagHash = computed.hash;
    this.seededDiagnosticOnly = true;
  }

  /**
   * Seeds the tracker with the last compile persisted for this workspace.
   * Unlike pasted diagnostics, this is a real baseline: an identical failing
   * compile counts as unchanged instead of being treated as new progress.
   */
  seedPreviousCompileState(state: {
    compileState: "passed" | "failed";
    diagnostics: string[];
    stderr?: string;
  }): void {
    if (this.compileStateValue !== "not_run" || this.latestDiagnostics.length > 0) {
      return;
    }
    if (state.compileState === "passed") {
      this.compileStateValue = "passed";
      this.lastDiagHash = "diag:clean";
      return;
    }
    this.compileStateValue = "failed";
    this.latestDiagnostics = state.diagnostics.slice(0, 5);
    this.lastDiagHash = computeDiagnosticsHash([], state.stderr ?? "", false).hash;
  }

  private applyCompileResult(
    computed: { hash: string; lines: string[] },
    compileOk: boolean,
    addedEvidenceKeys: string[],
    diagLabel: string
  ): { changedCompileState: boolean; unchangedDiagnostic: boolean } {
    let changedCompileState = false;
    let unchangedDiagnostic = false;
    const prevCompileState = this.compileStateValue;
    const nextCompileState: CompileState = compileOk ? "passed" : "failed";
    if (prevCompileState !== nextCompileState) {
      changedCompileState = true;
    }
    this.compileStateValue = nextCompileState;

    if (compileOk) {
      this.seededDiagnosticOnly = false;
      this.latestDiagnostics = [];
      this.unchangedDiagCountValue = 0;
      if (this.lastDiagHash !== computed.hash) {
        changedCompileState = true;
      }
      this.lastDiagHash = computed.hash;
      this.addEvidence("diag:clean", diagLabel, addedEvidenceKeys);
      return { changedCompileState, unchangedDiagnostic };
    }

    this.latestDiagnostics = computed.lines;
    if (this.seededDiagnosticOnly) {
      this.seededDiagnosticOnly = false;
      this.unchangedDiagCountValue = 0;
      changedCompileState = true;
    } else if (this.lastDiagHash && this.lastDiagHash === computed.hash) {
      this.unchangedDiagCountValue += 1;
      unchangedDiagnostic = true;
    } else {
      this.unchangedDiagCountValue = 0;
      changedCompileState = true;
    }
    this.lastDiagHash = computed.hash;
    this.addEvidence(
      computed.hash,
      computed.lines[0] ? `diagnostic: ${computed.lines[0]}` : diagLabel,
      addedEvidenceKeys
    );
    return { changedCompileState, unchangedDiagnostic };
  }

  /**
   * Checks whether a tool call semantically repeats an already-executed lookup
   * without widening its search scope.
   */
  isSemanticRepeat(toolName: string, args: Record<string, unknown>): boolean {
    const desc = describeSemanticLookup(toolName, args);
    if (!desc) return false;
    const seenScopes = this.semanticScopes.get(desc.baseKey);
    if (!seenScopes) return false;
    if (seenScopes.has("all") || seenScopes.has(desc.scope)) {
      return true;
    }
    return seenScopes.has("workspace") && seenScopes.has("libraries") && desc.scope === "all";
  }

  recordSemanticCall(toolName: string, args: Record<string, unknown>): void {
    const desc = describeSemanticLookup(toolName, args);
    if (!desc) return;
    let scopes = this.semanticScopes.get(desc.baseKey);
    if (!scopes) {
      scopes = new Set();
      this.semanticScopes.set(desc.baseKey, scopes);
    }
    scopes.add(desc.scope);
  }

  recordSemanticRepeatSkipped(): void {
    this.repeatedSemanticCountValue += 1;
  }

  private addEvidence(key: string, fact: string, addedKeys: string[]): void {
    if (!this.evidence.has(key)) {
      this.evidence.set(key, fact);
      addedKeys.push(key);
    }
  }

  /**
   * Evaluates a single tool execution against the evidence ledger.
   * Empty searches or repeated identical facts produce zero new evidence.
   */
  evaluateToolResult(
    toolName: string,
    args: Record<string, unknown>,
    success: boolean,
    output: Record<string, unknown> | undefined
  ): ToolEvaluationResult {
    const addedEvidenceKeys: string[] = [];
    if (!success) {
      return {
        productive: false,
        addedEvidenceKeys,
        changedFile: undefined,
        changedCompileState: false,
        diagnosticHash: undefined,
        unchangedDiagnostic: false,
      };
    }

    const res = evaluateToolOutput(toolName, args, output || {}, {
      addEvidence: (key, fact) => this.addEvidence(key, fact, addedEvidenceKeys),
      setEvidence: (key, fact) => {
        this.evidence.set(key, fact);
        addedEvidenceKeys.push(key);
      },
      recordFileChanged: (path) => {
        this.fileEditVersion += 1;
        if (!this.filesChangedSet.has(path)) {
          this.filesChangedSet.add(path);
          this.filesChangedList.push(path);
        }
        return this.fileEditVersion;
      },
      applyCompile: (computed, ok, label) =>
        this.applyCompileResult(computed, ok, addedEvidenceKeys, label),
    });

    return {
      productive:
        addedEvidenceKeys.length > 0 ||
        res.changedFile !== undefined ||
        res.changedCompileState,
      addedEvidenceKeys,
      changedFile: res.changedFile,
      changedCompileState: res.changedCompileState,
      diagnosticHash: res.diagnosticHash,
      unchangedDiagnostic: res.unchangedDiagnostic,
    };
  }

  recordTurnOutcome(turnProductive: boolean): void {
    this.noEvidenceStreakValue = turnProductive ? 0 : this.noEvidenceStreakValue + 1;
  }

  summarizeKnownEvidence(maxItems = 5): string {
    const facts = Array.from(this.evidence.values());
    return facts.length === 0 ? "" : facts.slice(-maxItems).join("; ");
  }

  snapshot(): AgentProgressMetrics {
    return {
      noEvidenceStreak: this.noEvidenceStreakValue,
      repeatedSemanticCallCount: this.repeatedSemanticCountValue,
      unchangedDiagnosticCount: this.unchangedDiagCountValue,
      filesChanged: [...this.filesChangedList],
      compileState: this.compileStateValue,
      evidenceKeys: Array.from(this.evidence.keys()),
      diagnostics: [...this.latestDiagnostics],
    };
  }
}

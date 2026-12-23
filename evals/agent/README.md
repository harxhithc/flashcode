# Agent Harness Evals

Deterministic agent-loop fixtures for the FlashCode harness. Run them with:

```bash
pnpm test:evals
```

The runner (`src/services/agentEvals.test.mjs`) drives
`runAutonomousAgentLoop` with a scripted model and tool runtime, then validates
both the run outcome and every outgoing provider payload. Payload checks enforce
the transcript contract:

- every assistant tool call has a non-empty name and unique non-empty ID
- every tool result has a `tool_call_id` matching a preceding assistant call
- each assistant tool call has exactly one tool result
- orphan tool results and split call/result pairs are rejected
- providers that require it (Groq/Harmony, Gemini, Ollama) receive a `name` on
  every tool result

## Fixtures

| Fixture | What it protects |
| --- | --- |
| `radiolib-7-to-8-migration.json` | Preflight-driven `ConfigLoRa_t` + `setIrqAction` migration with compile verification |
| `groq-harmony-tool-history.json` | Harmony tool-result `name` invariant across a multi-step loop |
| `groq-gemini-provider-switch.json` | Bidirectional Groq ↔ Gemini mid-run switches with `thought_signature` preservation & stripping |
| `compaction-preserves-tool-pairs.json` | Pair-aware compaction at a tiny context budget |
| `compaction-cache-recovery.json` | Post-compaction cache recovery without breaking tool call/result pairing |
| `gemini-thought-signature-handoff.json` | Gemini `thought_signature` preservation across multi-turn tool handoffs |
| `empty-search-progress-guard.json` | Corrective message, forced action, and clean stop on zero-evidence loops |
| `max-step-summary.json` | Actionable max-step summary instead of a hidden timeline reference |
| `completed-outcome-summary.json` | Successful runs end with what changed, compile result, files changed, and next action |
| `provider-failure-blocker.json` | Provider errors surface the exact blocker and next action |
| `review-mode-staging.json` | Plan & Review mode stages diffs and does not auto-verify |
| `duplicate-lookup-guard.json` | Exact duplicate lookups skipped without burning the step budget |
| `library-migration-tools.json` | `library_migration` / `library_api` drive the patch without guesswork |
| `sx1278-api-mismatch.json` | Diagnostics → patch → compile verification path |
| `unchanged-diagnostics-blocker.json` | Repeated unchanged diagnostics stop with a concrete blocker |
| `plan-mode-read-only.json` | Plan mode rejects mutating tools and returns a deterministic multi-file plan |

Fixtures may declare an optional `provider` object (`id`, `model`, `baseUrl`).
When present, the runner uses that provider's capability profile for payload
invariants, so a Harmony-only rule is exercised against the Harmony profile.

### Definition-of-Done metrics

At the end of the run the suite evaluates the production plan's Section 5
targets and fails if any are missed:

| Target | Threshold |
| --- | --- |
| Single-file repair steps | median ≤ 6, p95 ≤ 12 |
| Eval suite pass rate | ≥ 90% |
| Post-patch compile verification | ≥ 95% |

Optional fixture `expect` fields feed the report:

- `repairClass: "single_file"` — counts the fixture toward the repair step budget.
- `stepsUsedAtMost: 8` — hard per-fixture ceiling (the plan's ≤ 8 stop criterion).
- `maxOutgoingChars: 60000` — optional token-pressure ceiling on outgoing payloads.

The formatted report is printed to the test log and written to
`$TMPDIR/flashcode-agent-eval-metrics.json` for CI artifacts.


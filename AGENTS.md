# FlashCode IDE — Engineering & Anti-Slop Rules (`AGENTS.md`)

> Canonical instructions for every AI agent and contributor working in this repository.
> Every change must meet production/enterprise quality while staying **minimal, bare-minimum, and free of AI slop**.

## 1. Core Mandate: Minimalism & Anti-Slop

- **Change only what the task requires.** No speculative features, fallback paths, config flags, options structs, abstractions, or "future-proofing." Do not refactor or reformat unrelated code.
- **Zero-bloat diffs.** Prefer editing existing owning modules over adding new files. Delete dead code, unused imports, dead parameters, stale shims, and redundant assertions immediately instead of keeping them "just in case."
- **No unnecessary wrappers or barrels.** Do not create single-function pass-through helpers, one-off DTO/context structs with a single caller, or re-export barrel files. Import from the owning module directly (`src/services/ai.ts` is the only deliberate TS facade).
- **Extract only real reuse.** Deduplicate genuine clones (`>=2` real call sites with non-trivial logic). Do not prematurely generalize across unrelated domains.
- **Keep code flat and direct.** Use early returns, explicit data flow, narrow interfaces, and deep modules (simple public surface, meaningful work inside). Avoid deep nesting and redundant defensive checks for invariants already guaranteed by types or callers.
- **No AI-slop comments.** Never narrate what code does, restate types/signatures, add section banners (`// ====`), or leave dead `TODO` stubs. Comment **only** non-obvious *why* (hardware timing, wire protocol quirks, security invariants, OS `cfg` arms).
- **Zero new dependencies** (npm or Cargo) unless explicitly requested. Copyleft (`GPL`/`AGPL`) deps are forbidden by `cargo-deny` and license audits.

## 2. Architecture, Types & Test Hygiene

- **File-size discipline** (`scripts/check-file-size.mjs --mode enforce`):
  - Keep new files cohesive and right-sized: avoid god files (`>500L` warns, `>600L` fails unless allowlisted, `>1,000L` hard-fails) and avoid micro-fragmentation (`<=40L` single-function files flagged by `scripts/check-tiny-files.mjs`).
- **Rust cleanliness:**
  - Zero bare `#[allow(dead_code)]` or `#[allow(unused_imports)]` in `src-tauri/src/` (ratcheted to `0` by `scripts/check-rust-allow-ratchet.mjs`).
  - No `.unwrap()` / `.expect()` on untrusted inputs or external process results in library/command paths; return typed `AppError` / structured errors.
  - Keep `#[allow(clippy::too_many_arguments)]` and `#[allow(unused_mut)]` strictly for frozen IPC signatures or cross-OS `cfg` arms. Pass shared context structs when a group of functions repeats the same parameters.
- **TypeScript / SolidJS:**
  - Strict `tsconfig.json` applies (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`). Zero `any` (`: any`, `as any`, `<any>`).
  - Any module reachable from `src/services/**/*.test.mjs` must be **Node 22 erasable TS**: explicit `.ts` import extensions, no `enum`/namespaces/parameter properties, no top-level Solid JSX or Vite-only imports. Keep pure testable logic in `src/services/ui/*.ts` and pure Node seams like `src/services/policyHelpers.ts` (never merge with Solid-importing modules).
  - Preserve SolidJS reactive tracking and `onCleanup` teardown. Do not introduce a DOM test stack; UI smoke stays in WDIO.
- **Tests:**
  - Place all frontend unit tests under `src/services/**/*.test.mjs` (enforced by `scripts/check-test-glob.mjs` across `package.json` and `.github/workflows/ci.yml`).
  - Zero unused ESM imports and zero duplicate `test("...")` titles (`scripts/check-unused-imports-and-dup-tests.mjs`).
  - Preserve all `16` fixtures under `evals/agent/` and all `23` entries in `evals/rust-capability-matrix.json`; never weaken or drop unique assertions during refactors.
  - Test behavior through public boundaries, not private internals.
- **Manifests & Docs:**
  - Keep `scripts/architecture-baseline.json` free of dead snapshots; update `sizeLedger` / `testFiles` only when files cross `>500L` or tests are added/removed.
  - Keep all repo-relative paths cited in docs accurate (`scripts/check-doc-paths.mjs`).

## 3. Enterprise & Open-Core Invariants (Never Simplify Away)

Do **not** delete, bypass, or weaken any of the following, even when simplifying:

- **Security & Air-Gapped Governance:** Fail-closed policy enforcement (`src-tauri/src/engine/policy.rs`), path traversal/NUL/symlink/system-path sandboxing (`src-tauri/src/engine/paths.rs`), OS keychain secrets (`src-tauri/src/engine/secrets.rs`), HTTP guards (`src-tauri/src/engine/http.rs`), RFC1918 OTA + keyring scoping (`src-tauri/src/engine/ota.rs`), Zip-Slip `enclosed_name()` archive checks, and SHA-256 download verification.
- **Subprocess & Hardware Safety:** Unix `process_group(0)` + negative-PID `SIGKILL` (`src-tauri/src/engine/process.rs`), serial FD/HANDLE join safety and `fs4` RAII locks (`src-tauri/src/engine/serial/session.rs`, `src-tauri/src/engine/serial/locks.rs`), DTR/RTS reset pulse timings (`src-tauri/src/engine/serial/control.rs`), and blocking autonomous agent access to hardware-flashing/reset tools (`src-tauri/src/engine/agent_tools/dispatch.rs`).
- **Cross-OS `cfg` Paths:** Never delete `cfg(windows)` or `cfg(macos)` code from a Linux-only audit — including `src-tauri/src/engine/serial/win_serial.rs`, `src-tauri/src/engine/git/watcher/windows_dir_watcher.rs`, `src-tauri/src/commands/fs_dialogs.rs`, `src-tauri/src/engine/platform.rs` (`unused_mut`), and the Linux WebKitGTK DMA-BUF fix in `src-tauri/src/main.rs`.
- **Attachment Sandboxing:** Magic-byte spoofing checks, bounded UTF-8, zip-bomb and PDF page/byte limits, and LRU eviction in `src-tauri/src/engine/attachments/ingest.rs` and `src-tauri/src/engine/attachments/store.rs`.
- **AI Wire Quirks & KV-Cache Stability:**
  - Keep `messages[0]` prefix byte-stable (`src/services/agent/budget.ts`, `src/services/agent/transcript.ts`), Anthropic `cache_control: ephemeral` breakpoints (`src-tauri/src/engine/ai/providers/payload/anthropic.rs`), and local `Semaphore(1)` serialization (`src-tauri/src/engine/ai/providers/local_slots.rs`).
  - Preserve provider quirks: Gemini `thought_signature` round-tripping, Groq Harmony & `deepseek-r1` rules, OpenAI reasoning-model `temperature` omission (`src-tauri/src/engine/ai/providers/payload/openai.rs`), SSE partial-frame/`<think>` buffering, atomic tool-pair compaction, and cloud↔local failover locality isolation.
- **Open-Core SPDX Boundary:**
  - Never merge `Apache-2.0` and `LicenseRef-FlashCode-Proprietary` files.
  - Dependency direction is strictly one-way (**proprietary → core**). Shared core primitives like `src-tauri/src/engine/library_scan.rs` stay Apache-2.0; never strip `#[cfg(feature = "proprietary")]` gates or remove `src-tauri/src/extensions.rs`.
  - Any added, renamed, or deleted proprietary file must be synced in `scripts/proprietary-files.json` in the same change.
- **External & Order-Sensitive Contracts:**
  - Do not alter registered Tauri commands in `src-tauri/src/lib.rs`, `AppError` shape (`{code, message}`), or Vite manual chunks (`preload-helper`, `monaco-vendor`, `icons-vendor`) without explicit approval.
  - Preserve `POPULAR_BOARD_FQBNS` array order (guarded by a SHA-256 test).

## 4. Workflow & Mandatory Verification Gate

Before finishing any change, run the checks relevant to the touched scope — and the full gate for cross-cutting or Rust+TS changes (run sequentially to keep memory/CPU bounded):

```bash
export PKG_CONFIG_PATH=/usr/lib/x86_64-linux-gnu/pkgconfig:/usr/share/pkgconfig

# 1. Frontend
pnpm typecheck
node --test --test-concurrency=1 "src/services/**/*.test.mjs"
pnpm build

# 2. All 11 architecture & anti-slop guardrails
node scripts/check-file-size.mjs --mode enforce
node scripts/check-duplicate-helpers.mjs
node scripts/check-spdx.mjs
node scripts/check-import-boundaries.mjs
node scripts/check-test-glob.mjs
node scripts/check-bundle-chunks.mjs
node scripts/check-rust-allow-ratchet.mjs
node scripts/check-unused-imports-and-dup-tests.mjs
node scripts/check-doc-paths.mjs
node scripts/check-dead-exports.mjs --mode warn
node scripts/check-tiny-files.mjs --mode warn

# 3. Rust dual-edition (when touching src-tauri/ or Rust-facing contracts)
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo check --manifest-path src-tauri/Cargo.toml --no-default-features -j 1
cargo check --manifest-path src-tauri/Cargo.toml --features proprietary -j 1
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-default-features -j 1 -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --features proprietary -j 1 -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features -j 1
cargo test --manifest-path src-tauri/Cargo.toml --features proprietary -j 1
cargo check --manifest-path src-tauri/Cargo.toml --tests --features hardware-hil -j 1
```

If a task touches `cfg(windows)` code or platform builds, call out that Windows CI verification is still needed.

## 5. Reporting Discipline

- Report only what was changed, what was verified (with real command output/counts), and any remaining blocker or unverified platform path.
- Never claim a check passed without running it on the final tree.

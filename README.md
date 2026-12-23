<div align="center">
  <img src="public/logo.png" alt="FlashCode IDE Logo" width="76" height="76" />
  <h1>FlashCode IDE</h1>
  <p><strong>Fast, minimalist, intelligent desktop IDE for embedded systems.</strong></p>
  <p>Built with Tauri v2, SolidJS, Tailwind CSS v4, and Rust on top of bundled <code>arduino-cli</code>, <code>ccache</code>, and optional <code>clangd</code>.</p>

  <p>
    <a href="https://github.com/harxhithc/flashcode/releases">
      <img src="https://img.shields.io/badge/release-v0.1.0-eab308?style=flat-square" alt="Release v0.1.0" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/license-Apache--2.0-27272a?style=flat-square" alt="License: Apache-2.0" />
    </a>
    <img src="https://img.shields.io/badge/platform-Linux%20%7C%20Windows-27272a?style=flat-square" alt="Platform: Linux | Windows" />
    <img src="https://img.shields.io/badge/stack-Tauri%20v2%20%E2%80%A2%20SolidJS%20%E2%80%A2%20Rust-06b6d4?style=flat-square" alt="Stack: Tauri v2, SolidJS, Rust" />
    <a href="https://github.com/harxhithc/flashcode/actions/workflows/ci.yml">
      <img src="https://github.com/harxhithc/flashcode/actions/workflows/ci.yml/badge.svg" alt="CI Quality Gate" />
    </a>
  </p>

  <p>
    <a href="https://flashcodeide.com">Website</a> ·
    <a href="#highlights">Highlights</a> ·
    <a href="#install">Install</a> ·
    <a href="#shortcuts">Shortcuts</a> ·
    <a href="#development">Development</a>
  </p>
</div>

<p align="center">
  <a href="assets/demo.mp4">
    <img src="assets/demo.webp" alt="FlashCode IDE demo: ccache builds, memory tracking, concurrent USB and OTA flashing, and Flash Agent datasheet RAG" width="840" />
  </a>
  <br />
  <sub><a href="assets/demo.mp4">Watch full 720p demo with audio (MP4)</a></sub>
</p>

---

## Highlights

- **Fast Native Workbench** — Lightweight Tauri v2 + Rust backend with Monaco Editor, multi-file sketch tabs, built-in example browser, sketchbook detection (including Windows OneDrive `Documents\Arduino`), and `clangd` IntelliSense backed by cached `compile_commands.json` (no clutter in your repo).
- **Zero-Click Compile & Flash** — Detects missing `#include` headers and installs libraries, caches toolchains with bundled `ccache` (`37.5s` cold → `8.2s` warm on ESP32-S3), exports reproducible `sketch.yaml` profiles, and seeds **30 curated starter Arduino libraries** on first run.
- **Resumable Downloads Manager** — Boards Manager, Library Manager, and Downloads drawer with pause/resume/cancel/delete, SHA-256 verification, stall watchdog, and persistent download queues.
- **Pinout & Conflict Guard** — Interactive board pinout inspector catches strapping pin, input-only, internal flash, and shared peripheral collisions before you flash.
- **Serial Console, Plotter, Backtrace & Memory Analyzer** — Native USB & mDNS port discovery (numeric `COM` sorting on Windows, `/dev/serial/by-id` + `/sys/class/tty` on Linux), 16-channel telemetry plotter with PNG/CSV export, hex dump view, multi-window `fs4` port lock handoff, `addr2line` crash backtrace decoding, and ELF RAM/Flash symbol analysis.
- **Wireless OTA Flashing** — mDNS (`_arduino._tcp`) discovery, manual IP targets, keychain-scoped OTA passwords, and `espota.py` / network uploads with Air-Gapped RFC1918 subnet enforcement.
- **Integrated Source Control** — Built-in Git drawer with live workspace watching (`inotify` on Linux, self-recovering `FindFirstChangeNotificationW` on Windows), staging, inline hunk diffs, checkpoints, branch management, commit graph, and GitHub PAT / `gh` CLI publish.
- **Flash Agent (AI Copilot)** — Inline completion, compiler error translation, hunk diff review, and datasheet RAG (`.pdf`, `.docx`, `.md`, `.csv`, `.txt`, images) via cloud providers or 100% offline with Ollama / LM Studio.
- **Enterprise Air-Gapped Governance & Keychain Security** — Fail-closed admin policy (`/etc/flashcode/policy.json`, `%PROGRAMDATA%\FlashCode\policy.json`), OS keychain storage (Secret Service on Linux, Windows Credential Manager with locale-independent purge), hardened path/symlink/Zip-Slip sandboxing, and Windows Job Object process-tree cleanup.
- **Signed Auto-Updates & Clean Uninstall** — Ed25519-verified updates gated against active compiles/flashes, draft-gated releases with SBOM (`THIRD_PARTY_LICENSES.txt`) and sidecar notices, and an in-app uninstaller that preserves user sketches and admin policies.

## Ecosystem Support

| Category | Supported |
| --- | --- |
| **Boards & MCUs** | Arduino (AVR, MegaAVR, SAMD, Renesas UNO, Mbed Nano), ESP32, ESP8266, RP2040, STM32, Teensy |
| **AI Providers** | Groq, Google Gemini, OpenAI, Anthropic Claude, NVIDIA NIM, OpenRouter, Ollama (local), LM Studio (local), Custom OpenAI-compatible |

## Install

Download prebuilt packages from [Releases](https://github.com/harxhithc/flashcode/releases):

| OS | Architecture | Packages | Status |
| --- | --- | --- | --- |
| **Linux** | `x86_64` | `.AppImage`, `.deb` | Primary (`.deb` preserves `/etc/flashcode/policy.json` on purge) |
| **Windows** | `x86_64` | `.exe` NSIS Installer | Primary (WebView2 bootstrapper; Windows `longPathAware` manifest) |
| **macOS** | `arm64` / `x86_64` | — | Deferred (see [docs/cross-platform/00_MASTER_PLAN.md](docs/cross-platform/00_MASTER_PLAN.md)) |

Release installers bundle unmodified standalone sidecars with SHA-256 verification and upstream notices (see [src-tauri/resources/THIRD_PARTY_SIDECAR_NOTICES.txt](src-tauri/resources/THIRD_PARTY_SIDECAR_NOTICES.txt)):

- `arduino-cli` `1.6.0` (`GPL-3.0-only`, isolated child process)
- `ccache` `4.14.4` (`GPL-3.0-or-later`, isolated child process)
- **30 starter Arduino libraries** under `src-tauri/resources/starter-libs/`

> [!NOTE]
> `clangd` (for C/C++ IntelliSense), `git` / `gh` (for Source Control), and `python3` (for `espota.py` OTA uploads) are discovered automatically from your system or installed board toolchains when present. On Linux, grant serial access with `sudo usermod -a -G dialout $USER` (Debian/Ubuntu) or `sudo usermod -a -G uucp $USER` (Arch/Fedora), then log out and back in.

## Shortcuts

| Action | Shortcut |
| --- | --- |
| Save / Save As | `Ctrl+S` / `Ctrl+Shift+S` |
| Open File | `Ctrl+O` |
| New File / New Window | `Ctrl+N` / `Ctrl+Shift+N` |
| Close Tab / Close Sketch | `Ctrl+W` / `Ctrl+Shift+W` |
| Verify (Compile) | `Ctrl+B` or `Ctrl+R` |
| Upload (Flash) | `Ctrl+U` |
| Search Console Logs / Clear Console | `Ctrl+F` / `Ctrl+L` |
| Commit Message Submit (Git) | `Ctrl+Enter` |
| Toggle Fullscreen | `F11` |

## Development

<details>
<summary><strong>Prerequisites, architecture, and build/test commands</strong></summary>

### Prerequisites

- **Node.js** `22` recommended (`20+`) & **pnpm** `12` (CI) / `9+`
- **Rust** stable toolchain (`rustfmt`, `clippy`)
- **Linux**: `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`, `libudev-dev`, `libsecret-1-dev`
- **Windows**: Visual Studio C++ Build Tools (MSVC) & WebView2 Runtime

### Architecture

- `src/` — SolidJS, TypeScript (`strict`, Node-22 erasable modules in `src/services/`), Tailwind CSS v4, Monaco Editor, Vite 8
- `src-tauri/` — Tauri v2, Rust, Tokio, `111` registered IPC commands, `arduino-cli` & `ccache` sidecars, `clangd` LSP, Git/OTA/Serial/Toolchain/Uninstall engines
- `scripts/` — Sidecar & starter-lib fetchers plus 11 architecture, bundle-budget, SPDX, and test-hygiene guardrails
- `evals/` — `16` autonomous agent eval fixtures (`evals/agent/`) and `23` Rust provider capability matrix entries (`evals/rust-capability-matrix.json`)
- `docs/cross-platform/` — Cross-platform compatibility master plan and phase blueprints

### Commands

```bash
# Install dependencies
pnpm install

# Fetch bundled sidecars & starter libraries (also run automatically by tauri dev/build)
pnpm prepare:sidecars
pnpm prepare:starter-libs

# Run desktop app in development mode
pnpm tauri dev

# Build installer (Full edition default; append `-- --no-default-features` for Community edition)
pnpm tauri build

# Frontend checks, 70 unit test suites, agent evals, and production bundle
pnpm typecheck && pnpm test && pnpm test:evals && pnpm build

# Architecture, bundle, SPDX, and hygiene guardrails
node scripts/check-file-size.mjs --mode enforce
node scripts/check-duplicate-helpers.mjs
node scripts/check-spdx.mjs
node scripts/check-import-boundaries.mjs
node scripts/check-test-glob.mjs
node scripts/check-bundle-chunks.mjs --max-index-raw-kb 275 --max-index-gz-kb 80
node scripts/check-rust-allow-ratchet.mjs
node scripts/check-unused-imports-and-dup-tests.mjs
node scripts/check-doc-paths.mjs

# Rust formatting, Clippy, tests (Community & Full), and HIL compile check
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --no-default-features --all-targets -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --features proprietary --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features
cargo test --manifest-path src-tauri/Cargo.toml --features proprietary
cargo check --manifest-path src-tauri/Cargo.toml --tests --features hardware-hil

# License policy audit (Linux & Windows x64/arm64 graph targets)
cargo deny --manifest-path src-tauri/Cargo.toml check licenses
```

</details>

## License

- **Core IDE Workbench** — Licensed under [Apache License, Version 2.0](LICENSE) (standalone open-source build via `--no-default-features`).
- **Flash Agent & Datasheet RAG Engine** — `108` files marked `SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary` (tracked in [scripts/proprietary-files.json](scripts/proprietary-files.json)) are governed by [LICENSE-PROPRIETARY](LICENSE-PROPRIETARY) (**free for personal, student, and hobbyist use**; All Commercial Rights Reserved).
- **Governance** — See [NOTICE](NOTICE), [COMPLIANCE.md](COMPLIANCE.md), [CONTRIBUTING.md](CONTRIBUTING.md), and [AGENTS.md](AGENTS.md).

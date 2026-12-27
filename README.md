<div align="center">
  <img src="public/logo.png" alt="FlashCode IDE Logo" width="76" height="76" />
  <h1>FlashCode IDE</h1>
  <p><strong>Fast, minimalist, AI-native desktop IDE for embedded systems.</strong></p>
  <p>Tauri v2 · SolidJS · Rust · <code>arduino-cli</code> · <code>ccache</code> · <code>clangd</code></p>

  <p>
    <a href="https://github.com/harxhithc/flashcode/releases/latest">
      <img src="https://img.shields.io/badge/release-v0.2.0-eab308?style=flat-square" alt="Release v0.2.0" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/license-Apache--2.0%20%2B%20Source--Available-27272a?style=flat-square" alt="License: Apache-2.0 + Source-Available" />
    </a>
    <img src="https://img.shields.io/badge/platform-Linux%20%7C%20Windows-27272a?style=flat-square" alt="Platform: Linux | Windows" />
    <a href="https://github.com/harxhithc/flashcode/actions/workflows/ci.yml">
      <img src="https://github.com/harxhithc/flashcode/actions/workflows/ci.yml/badge.svg" alt="CI Quality Gate" />
    </a>
  </p>

  <p>
    <a href="https://github.com/harxhithc/flashcode/releases/latest">Download</a> ·
    <a href="#features">Features</a> ·
    <a href="#shortcuts">Shortcuts</a> ·
    <a href="#development">Development</a> ·
    <a href="CHANGELOG.md">Changelog</a> ·
    <a href="#license">License</a> ·
    <a href="https://flashcodeide.com">Website</a>
  </p>
</div>

<p align="center">
  <a href="assets/demo.mp4">
    <img src="assets/demo.webp" alt="FlashCode IDE demo: ccache builds, memory tracking, concurrent USB and OTA flashing, and Flash Agent AI" width="840" />
  </a>
  <br />
  <sub><a href="assets/demo.mp4">Watch full 720p demo with audio (MP4)</a></sub>
</p>

---

## Features

- **Fast Native Workbench** — Lightweight Tauri v2 + Rust core with Monaco Editor, multi-file sketch tabs, example browser, and `clangd` IntelliSense.
- **Fast Compile & Flash** — Cached builds with bundled `ccache` (`37.5s` cold → `8.2s` warm on ESP32-S3), auto-detects missing `#include` libraries, reproducible `sketch.yaml` profiles, and **30 starter Arduino libraries** pre-seeded on first run.
- **Pinout & Conflict Guard** — Flags strapping pin, input-only, internal flash, and shared peripheral collisions before you flash.
- **Serial Console, Plotter & Debug** — USB/mDNS port discovery, 16-channel plotter (CSV/PNG export), hex dump, multi-window port lock handoff, `addr2line` backtrace decoding, and ELF RAM/Flash symbol breakdown.
- **Wireless OTA Flashing** — mDNS (`_arduino._tcp`) discovery, manual IP targets, OS keychain OTA passwords, and RFC1918 subnet enforcement.
- **Integrated Git** — Live workspace watching, staging, inline diffs, checkpoints, branch switching, commit graph, and GitHub push.
- **Flash Agent (AI Copilot)** — Inline completion, compiler error translation, hunk diff review, and local file attachments (`.pdf`, `.docx`, `.md`, `.csv`, `.txt`, images — chunked with BM25 keyword retrieval) with BYOK cloud providers or local Ollama / LM Studio.
- **Enterprise-Ready Security** — Fail-closed admin policy, OS keychain secrets, path/symlink/Zip-Slip sandboxing, signed Ed25519 auto-updates, SBOM generation, and a clean uninstaller that preserves user sketches.

**Supported ecosystems:** Arduino (AVR, MegaAVR, SAMD, Renesas UNO, Mbed Nano), ESP32, ESP8266, RP2040, STM32, Teensy  
**AI providers:** Groq, Google Gemini, OpenAI, Anthropic Claude, NVIDIA NIM, OpenRouter, Ollama, LM Studio, custom OpenAI-compatible endpoints

## Install

Download prebuilt installers from [GitHub Releases](https://github.com/harxhithc/flashcode/releases/latest):

| OS          | Architecture       | Packages              |
| ----------- | ------------------ | --------------------- |
| **Linux**   | `x86_64`           | `.AppImage`, `.deb`   |
| **Windows** | `x86_64`           | `.exe` NSIS Installer |
| **macOS**   | `arm64` / `x86_64` | Not yet available     |

Installers bundle unmodified external CLI sidecars (isolated child processes; see [THIRD_PARTY_SIDECAR_NOTICES.txt](src-tauri/resources/THIRD_PARTY_SIDECAR_NOTICES.txt)): `arduino-cli` `1.6.0` (`GPL-3.0-only`), `ccache` `4.14.4` (`GPL-3.0-or-later`), and **30 starter Arduino libraries**.

> [!NOTE]
> `clangd` (IntelliSense), `git` / `gh` (Source Control), and `python3` (OTA uploads) are detected automatically from your system or installed board toolchains. On Linux, grant serial access with `sudo usermod -a -G dialout $USER` (Debian/Ubuntu) or `sudo usermod -a -G uucp $USER` (Arch/Fedora), then log out and back in.

## Shortcuts

| Action                         | Shortcut                  |
| ------------------------------ | ------------------------- |
| Save / Save As                 | `Ctrl+S` / `Ctrl+Shift+S` |
| Open File                      | `Ctrl+O`                  |
| New File / New Window          | `Ctrl+N` / `Ctrl+Shift+N` |
| Close Tab / Close Sketch       | `Ctrl+W` / `Ctrl+Shift+W` |
| Verify (Compile)               | `Ctrl+B` or `Ctrl+R`      |
| Upload (Flash)                 | `Ctrl+U`                  |
| Search Console / Clear Console | `Ctrl+F` / `Ctrl+L`       |
| Submit Commit Message (Git)    | `Ctrl+Enter`              |
| Toggle Fullscreen              | `F11`                     |

## Development

<details>
<summary><strong>Prerequisites, commands, and releasing</strong></summary>

### Prerequisites

- **Node.js** `22` (`20+`) & **pnpm** `12` (`9+`)
- **Rust** stable (`rustfmt`, `clippy`)
- **Linux:** `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`, `libudev-dev`, `libsecret-1-dev`
- **Windows:** Visual Studio C++ Build Tools (MSVC) & WebView2 Runtime

### Layout

- `src/` — SolidJS, TypeScript (`strict`), Tailwind CSS v4, Monaco Editor, Vite 8
- `src-tauri/` — Tauri v2, Rust, Tokio, sidecar & engine modules
- `scripts/` — Sidecar/library fetchers, release script, and architecture/SPDX guards
- `evals/` — Agent eval fixtures and Rust provider capability matrix

### Commands

```bash
pnpm install              # Install dependencies
pnpm tauri dev            # Run in dev mode (auto-fetches sidecars & starter libs)
pnpm tauri build          # Build Full edition (append `-- --no-default-features` for Community)

pnpm typecheck && pnpm test && pnpm test:evals && pnpm build
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features
cargo test --manifest-path src-tauri/Cargo.toml --features proprietary

# Bump package.json, tauri.conf.json, Cargo.toml, Cargo.lock, commit, tag, and push
pnpm release patch        # or: minor | major | 0.2.0-rc1
```

See [AGENTS.md](AGENTS.md) for the full verification gate and engineering rules.

</details>

## License

FlashCode IDE uses a single-repo **open-core / source-available** model:

- **Core IDE (`Apache-2.0`)** — Licensed under [Apache License, Version 2.0](LICENSE). Build a 100% open-source Community binary with `--no-default-features`.
- **Flash Agent & Document Attachments (`LicenseRef-FlashCode-Proprietary`)** — Free for personal, student, and hobbyist use; commercial, SaaS, and redistribution rights reserved under [LICENSE-PROPRIETARY](LICENSE-PROPRIETARY) (see [scripts/proprietary-files.json](scripts/proprietary-files.json)).
- **Compliance & Contributing** — See [NOTICE](NOTICE), [COMPLIANCE.md](COMPLIANCE.md), and [CONTRIBUTING.md](CONTRIBUTING.md).

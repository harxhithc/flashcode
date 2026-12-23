# License & Architectural Compliance Boundary

FlashCode IDE uses a single-repository Open-Core structure:

- **Core IDE Workbench (`Apache-2.0`):** All core editor, LSP, toolchain, serial monitor/plotter, pinout, memory analyzer, backtrace decoder, and Git modules (plus standalone `--no-default-features` Community builds) are licensed under the **Apache License, Version 2.0** (see [LICENSE](LICENSE)).
- **Proprietary AI Agent & Attachment Engine (`LICENSE-PROPRIETARY`):** Modules marked with `SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary` (`src-tauri/src/engine/agent_tools/{mod,dispatch,envelope,schemas,handlers/*}.rs`, `src-tauri/src/engine/attachments/*.rs`, and the autonomous agent/attachment TypeScript helpers under `src/`) remain protected under [LICENSE-PROPRIETARY](LICENSE-PROPRIETARY) (free for personal, hobbyist, and educational use; commercial/enterprise redistribution requires a license from the copyright holder).

See [NOTICE](NOTICE) for full attribution details.

This document records the architectural boundaries that keep FlashCode IDE's binary distribution free of copyleft (`GPL`/`AGPL`) linkage contamination and clarify ownership of user projects.

---

## 1. External Toolchain Process Isolation

FlashCode IDE **never statically or dynamically links** against GPL-licensed compiler, flashing, or VCS software. External developer tools remain separate executables invoked strictly as **independent OS child processes** communicating only over standard OS inter-process boundaries (`argv` CLI arguments, environment variables, `stdin`/`stdout`/`stderr` pipes, and standard project files):

- `arduino-cli` & `ccache` — bundled as unmodified Tauri sidecar executables ("mere aggregation"; see [src-tauri/resources/THIRD_PARTY_SIDECAR_NOTICES.txt](src-tauri/resources/THIRD_PARTY_SIDECAR_NOTICES.txt) for upstream GPL-3.0 notices and source links)
- `clangd` — C/C++ language server communicated with exclusively over JSON-RPC 2.0 (`Content-Length` stdio framing)
- `avrdude` / `esptool` / `espota.py` — microcontroller bootloader flashing tools invoked by `arduino-cli` or as external helper processes
- `git` & `gh` — version control and optional GitHub CLI operations executed via CLI subprocess invocations

Because communication occurs strictly across process boundaries using standard command-line and LSP protocols without shared memory or linking, FlashCode IDE constitutes an **aggregate / independent program** rather than a derivative work of those external CLI utilities.

---

## 2. Dependency License Policy

All bundled Rust crates and npm runtime packages are audited automatically in CI (see [src-tauri/deny.toml](src-tauri/deny.toml) and [.github/workflows/ci.yml](.github/workflows/ci.yml)) to reject `GPL-2.0`, `GPL-3.0`, `AGPL-3.0`, and unknown copyleft dependencies.

Release artifacts include an auto-generated Software Bill of Materials (`THIRD_PARTY_LICENSES.txt`) produced by [.github/workflows/release.yml](.github/workflows/release.yml).

---

## 3. User Code, Sketches, & Secrets Ownership

- **User Sketches & Libraries:** All firmware source code (`.ino`, `.cpp`, `.h`, `sketch.yaml`, libraries, and Git repositories) opened, edited, or compiled inside FlashCode IDE remains 100% owned and licensed under whatever terms the author chooses.
- **API Keys & Tokens:** Credentials entered for BYOK AI providers, GitHub authentication, or OTA passwords are stored locally in the host OS keychain or local storage according to user configuration and are never collected by FlashCode maintainers.

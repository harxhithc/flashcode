# Changelog

All notable changes to **FlashCode IDE** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2026-12-27

### Fixed

- Fixed auto-update downloads failing or timing out on slow connections by streaming updates to disk with automatic retries and HTTP `Range` resume.
- Verified update signatures and versions before marking an update ready to install, and automatically cleared corrupted cached files on failure.
- Kept update error messages visible in Settings until dismissed, preserved ready/downloading updates during failed re-checks, and added clear Resume/Retry actions.
- Populated `latest.json` release notes from `CHANGELOG.md` and verified signatures against uploaded `.sig` assets before publishing a release.

## [0.2.0] - 2026-12-27

### Added

- **Real-time USB serial port hotplug watcher**: Added a read-only background OS port watcher (`src-tauri/src/engine/serial/port_watch.rs`) that broadcasts `serial-ports-updated` whenever devices are attached, removed, or change metadata, plus immediate snapshot pushes on active serial session disconnects and re-syncs on window focus/visibility changes.
- **Non-blocking upload readiness gate**: Uploading now checks target board core readiness before acquiring `build_lock` or staging files. When a core is missing, actively downloading, paused, failed, blocked by Air-Gapped Mode, or unverifiable — or when an active sketch library download is in progress — Upload stops immediately with an actionable `[Upload Stopped]` message (starting or reporting progress in Downloads Manager without blocking the IDE or falsely showing `"Uploading firmware to board..."`).
- **Complete, race-free Upload cancellation**:
  - Added atomic per-run cancellation tracking (`BuildCancelRegistry` with `run_id` and bounded unmatched cancel buffering) so early cancels are never lost and stale cancels cannot abort a newer upload.
  - Made the TopBar **Upload** button clickable while uploading (displaying **Cancel** / **Stopping...**) and wired `Ctrl+U` to toggle cancellation, stopping both compile and flash phases plus the ESP32/ESP8266 115200-baud retry delay immediately.
  - Closing the owning sketch (tab close, close sketch, close all, close others, or window destruction) now cancels its active upload immediately, including if closed during the OTA password prompt, without interrupting uploads on unrelated sketches.
- **Hardened Serial Monitor copy**: Added `src/services/ui/clipboard.ts` running synchronous `execCommand("copy")` inside the click gesture (fixing silent WebKitGTK 4.1 Clipboard API failures) with `navigator.clipboard.writeText` fallback, ANSI stripping, Hex-dump and filtered-view support, empty-copy protection, selection/focus restoration, and explicit `Copied` / `Empty` / `Failed` feedback.
- **Release script & tests**: Added `pnpm release` (`scripts/release.mjs`) and unit test coverage for `BuildCancelRegistry`, `check_core_for_upload`, pre-cancelled uploads, `port_watch`, `mergeFreshUsbPorts`/`reconcilePortList`, `isUploadOwnerClosed`, `compiler.ts`, and `clipboard.ts`.

### Changed

- Decoupled USB port enumeration from mDNS OTA discovery and guarded frontend port reconciliation with monotonic sequence tracking so stale responses cannot overwrite live hotplug state; USB port updates remain active during compiles and uploads.
- Removed accent/cyan hover and active highlight bars from panel resize handles (`Console`, `Flash Agent`), removed the bright `border-accent` outer ring on selected `PortSelectorModal` cards, and removed the default outer focus ring on the TopBar port button.
- Refreshed `README.md` layout and BM25 file-retrieval documentation across `README.md`, `COMPLIANCE.md`, and attachment ingestion code.

### Fixed

- Filtered disappearing Unix `/sys/class/tty` ghost devices and sorted Unix serial port listings deterministically by `port_name`.
- Fixed `.github/workflows/release.yml` so `publish-sbom` runs when the reusable `ci` job is skipped by `ci-gate`, and updated it to publish release notes from `CHANGELOG.md`.
- Extracted `commands/build_tests.rs` from `commands/build.rs` to stay cleanly within file-size limits.

## [0.1.0] - 2026-12-23

### Added

- Initial public release of **FlashCode IDE** for Linux (`x86_64` `.AppImage` and `.deb`) and Windows (`x86_64` NSIS `.exe`) with signed Ed25519 auto-updates.
- Native Rust + Tauri v2 + SolidJS workbench with Monaco Editor, multi-file sketch tabs, example browser, and `clangd` IntelliSense.
- Bundled `arduino-cli` and `ccache` builds, auto-detection of missing `#include` libraries, reproducible `sketch.yaml` profiles, and 30 pre-seeded starter Arduino libraries.
- Pinout & Conflict Guard, 16-channel Serial Plotter (CSV/PNG export), Hex dump, multi-window port lock handoff, `addr2line` backtrace decoding, and ELF RAM/Flash memory analyzer.
- Wireless OTA flashing via mDNS (`_arduino._tcp`) and manual IP targets with OS keychain passwords and RFC1918 subnet enforcement.
- Integrated Git source control, Flash Agent AI copilot (BYOK cloud and local Ollama/LM Studio with BM25 document attachment retrieval), fail-closed admin policy, and clean uninstaller.

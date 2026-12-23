# Contributing to FlashCode IDE

Thank you for helping improve FlashCode IDE.

---

## 1. Contributor License Agreement (CLA)

To protect the project, its users, and long-term sustainability (including dual-licensing, commercial enterprise distributions, and potential acquisition transfers), **every Pull Request or code submission is governed by the following Contributor License Agreement**:

By submitting a Contribution (code, documentation, tests, assets, or patches) to this repository, you represent and agree that:

1. **Original Authorship & Rights:** The Contribution is your original work of authorship (or you hold full legal authority from your employer/rights holder to submit it), and you have not copied code from `GPL`, `AGPL`, or incompatible third-party sources.
2. **Perpetual License Grant to Maintainers:** You grant the FlashCode IDE project maintainers (`harxhithc` and successors/assignees) a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright and patent license to use, reproduce, modify, prepare derivative works of, publicly display, sublicense, distribute, and **re-license** your Contribution under **Apache-2.0** or alternative open-source or commercial/proprietary terms.
3. **No Employer Conflict:** Your submission does not infringe any agreement with a current or former employer.

If you cannot agree to these terms, please do not submit a Pull Request.

---

## 2. Local Development Setup

### Prerequisites

- **Node.js** `20+` and **pnpm** `9+`
- **Rust** stable toolchain (`rustfmt`, `clippy`)
- **`arduino-cli`** installed on `PATH` (or `~/.local/bin/arduino-cli`)
- **Linux system packages:** `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`, `libudev-dev`, `libsecret-1-dev`

### Common Commands

```bash
# Install frontend dependencies
pnpm install

# Launch desktop IDE in development mode
pnpm tauri dev

# Frontend checks & tests
pnpm exec tsc --noEmit
node --test "src/services/**/*.test.mjs"
node --test src/services/agentEvals.test.mjs
pnpm build

# Rust checks & unit tests (Hardware-in-the-Loop tests marked #[ignore] are skipped by default)
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --no-default-features -- -D warnings
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --features proprietary -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

---

## 3. Code & Compliance Standards

- Keep diffs focused and strictly typed (`tsc --noEmit` and `cargo clippy -- -D warnings` must pass cleanly).
- Do **not** add `.unwrap()` / `.expect()` on untrusted inputs or external process results in Rust library/command paths; return structured `AppError` / typed errors instead.
- Do **not** introduce `GPL` / `AGPL` crates or npm packages (verified automatically via `cargo-deny` and npm license checks in CI).
- Avoid adding AI/network endpoints that bypass `policy.rs` Air-Gapped governance or `secrets.rs` keychain handling.

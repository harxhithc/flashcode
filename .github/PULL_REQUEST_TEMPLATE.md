## Summary

<!-- Describe what this PR changes and why. -->

## Verification

- [ ] `pnpm exec tsc --noEmit` passes
- [ ] `node --test src/services/*.test.mjs` passes
- [ ] `pnpm build` succeeds cleanly
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check` passes
- [ ] `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` passes
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml` passes

## Contributor License Agreement & Compliance

By opening this Pull Request, I confirm that:

- [ ] I wrote this code myself (or have full authorization from the copyright holder), free of `GPL`/`AGPL` code copying and free of employer IP conflicts.
- [ ] No unapproved copyleft (`GPL`/`AGPL`) Rust crates or npm dependencies were introduced.
- [ ] I have read and agree to the **Contributor License Agreement (CLA)** in [CONTRIBUTING.md](CONTRIBUTING.md).

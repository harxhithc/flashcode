mod common;

#[cfg(test)]
mod hil_phase4 {
    use super::common::TempDirGuard;
    use flashcode_lib::commands::fs::{read_file_content, write_file_content};
    use flashcode_lib::engine::git::{
        ensure_embedded_gitignore, git_checkout_branch, git_commit, git_discard_file,
        git_file_diff, git_init_repo, git_list_branches, git_pull, git_push, git_stage_files,
        git_status, git_unstage_files,
    };
    use flashcode_lib::engine::library_manager::{
        install_library, prewarm_catalog, search_libraries, LibraryCatalogState,
    };
    use flashcode_lib::engine::paths::{resolve_sandboxed_path, validate_safe_user_path};
    use flashcode_lib::engine::pin_scanner::scan_sketch_pins;
    use flashcode_lib::engine::toolchain::ToolchainEngine;
    use flashcode_lib::extensions::provider;
    use std::fs;
    use std::path::Path;
    use std::process::Command;

    fn configure_test_git_user(dir: &Path) {
        for args in [
            ["config", "user.name", "FlashCode Tester"],
            ["config", "user.email", "tester@flashcode.local"],
        ] {
            let out = Command::new("git")
                .args(args)
                .current_dir(dir)
                .output()
                .expect("run git config");
            assert!(out.status.success(), "git config failed");
        }
    }

    #[tokio::test]
    #[cfg_attr(not(feature = "hardware-hil"), ignore = "Requires git CLI")]
    async fn hil_p4_01_git_lifecycle_stage_discard_branch_offline() {
        let guard = TempDirGuard::new("fc_hil_p4_git");
        let dir = &guard.path;
        let dir_str = dir.to_string_lossy().into_owned();
        let sketch_path = dir.join("main.ino");

        let v1_code =
            "void setup() {\n  Serial.begin(115200);\n}\nvoid loop() {\n  delay(100);\n}\n";
        fs::write(&sketch_path, v1_code).expect("write initial sketch");

        // P4-GIT-01: Init repo, .gitignore, initial commit
        let repo = git_init_repo(&dir_str).await.expect("git_init_repo");
        assert!(repo.is_repo);
        assert!(ensure_embedded_gitignore(&dir_str).await.is_ok());
        configure_test_git_user(dir);

        git_stage_files(&dir_str, vec!["main.ino".into(), ".gitignore".into()])
            .await
            .expect("stage initial files");
        git_commit(&dir_str, "chore: initial sketch".into())
            .await
            .expect("initial commit");

        // Edit file -> verify status 'M' + diff hunk -> Discard Changes -> verify exact HEAD restore
        let v2_code = "void setup() {\n  Serial.begin(115200);\n}\nvoid loop() {\n  // edit 1\n  delay(100);\n}\n";
        fs::write(&sketch_path, v2_code).expect("modify sketch");
        let st_mod = git_status(&dir_str).await.expect("status modified");
        assert_eq!(st_mod.modified.len(), 1);
        assert_eq!(st_mod.modified[0].path, "main.ino");

        let diff = git_file_diff(&dir_str, "main.ino".into(), false)
            .await
            .expect("git_file_diff");
        assert!(!diff.hunks.is_empty(), "Expected non-empty diff hunk");

        git_discard_file(&dir_str, "main.ino".into())
            .await
            .expect("git_discard_file");
        let after_discard = fs::read_to_string(&sketch_path).expect("read discarded file");
        assert_eq!(
            after_discard, v1_code,
            "Discarded file must match HEAD byte-for-byte"
        );
        assert_eq!(git_status(&dir_str).await.unwrap().total_changed, 0);

        // P4-GIT-03: Stage/Unstage, commit, create branch, switch back
        fs::write(&sketch_path, v2_code).expect("modify for branch test");
        git_stage_files(&dir_str, vec!["main.ino".into()])
            .await
            .expect("stage main.ino");
        git_unstage_files(&dir_str, vec!["main.ino".into()])
            .await
            .expect("unstage main.ino");
        git_stage_files(&dir_str, vec!["main.ino".into()])
            .await
            .expect("re-stage main.ino");
        git_commit(&dir_str, "feat: add edit 1".into())
            .await
            .expect("commit feature edit");

        let branches_before = git_list_branches(&dir_str).await.expect("list branches");
        let base_branch = branches_before
            .iter()
            .find(|b| b.is_current)
            .map(|b| b.name.clone())
            .unwrap_or_else(|| "main".to_string());

        git_checkout_branch(&dir_str, "feature-p4".into(), true)
            .await
            .expect("create branch feature-p4");
        let branch_code = "void setup(){}\nvoid loop(){ /* feature-p4 */ }\n";
        fs::write(&sketch_path, branch_code).expect("write branch change");
        git_stage_files(&dir_str, vec!["main.ino".into()])
            .await
            .expect("stage branch edit");
        git_commit(&dir_str, "feat: branch commit".into())
            .await
            .expect("commit branch edit");

        git_checkout_branch(&dir_str, base_branch.clone(), false)
            .await
            .expect("switch back to base branch");
        assert_eq!(
            fs::read_to_string(&sketch_path).unwrap(),
            v2_code,
            "Checking out base branch must restore base branch file content"
        );

        // P4-GIT-04: Offline unreachable remote pull/push returns clean Err without hanging
        let _ = Command::new("git")
            .args(["remote", "add", "origin", "http://127.0.0.1:9/offline.git"])
            .current_dir(dir)
            .output();
        let pull_res = git_pull(&dir_str).await;
        let push_res = git_push(&dir_str).await;
        assert!(pull_res.is_err(), "Offline pull should return clean Err");
        assert!(push_res.is_err(), "Offline push should return clean Err");
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Requires arduino-cli index/tools"
    )]
    async fn hil_p4_02_library_catalog_versions_and_isolated_install() {
        let lib_state = std::sync::Arc::new(LibraryCatalogState::new());
        prewarm_catalog(std::sync::Arc::clone(&lib_state)).await;
        let res = search_libraries(
            &lib_state,
            "ArduinoJson".to_string(),
            "All".to_string(),
            false,
            false,
            0,
            10,
        )
        .await;
        println!(
            "[HIL P4-PKG-01] ArduinoJson search count={}, top={:?}",
            res.total,
            res.libraries
                .first()
                .map(|l| (&l.name, &l.available_versions))
        );
        if !res.libraries.is_empty() {
            let aj = res
                .libraries
                .iter()
                .find(|l| l.name == "ArduinoJson")
                .expect("ArduinoJson present in populated library index");
            assert!(
                aj.available_versions.iter().any(|v| v.starts_with("6.")),
                "Expected ArduinoJson 6.x in available_versions: {:?}",
                aj.available_versions
            );
            assert!(
                aj.available_versions.iter().any(|v| v.starts_with("7.")),
                "Expected ArduinoJson 7.x in available_versions: {:?}",
                aj.available_versions
            );
        }

        // Verify empty or shell-injected library name fails safely without executing shell commands
        let marker = std::env::temp_dir().join("fc_p4_lib_pwned");
        let _ = fs::remove_file(&marker);
        let bad_lib = install_library(
            &lib_state,
            format!("NonExistentLib; touch {}", marker.display()),
            None,
        )
        .await;
        assert!(!bad_lib.success);
        assert!(
            !marker.exists(),
            "Shell metacharacter in install_library was executed!"
        );
    }

    #[tokio::test]
    #[cfg_attr(
        not(feature = "hardware-hil"),
        ignore = "Security fuzzing suite against workspace and commands"
    )]
    async fn hil_p4_03_path_traversal_symlink_and_shell_injection_fuzz() {
        let guard = TempDirGuard::new("fc_hil_p4_sec");
        let outside_guard = TempDirGuard::new("fc_hil_p4_outside");
        let sketch_dir = &guard.path;
        let outside_dir = &outside_guard.path;

        let outside_secret = outside_dir.join("secret.ino");
        fs::write(
            &outside_secret,
            "void setup(){ pinMode(34, OUTPUT); }\nvoid loop(){}\n",
        )
        .expect("write external file");

        // Escape symlinks inside sketch_dir (both file symlink & dir symlink)
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside_secret, sketch_dir.join("escape_file.ino"))
                .expect("create escaping file symlink");
            std::os::unix::fs::symlink(outside_dir, sketch_dir.join("escape_dir"))
                .expect("create escaping dir symlink");
        }

        // 1. validate_safe_user_path / read_file_content / write_file_content
        for bad in [
            "../../etc/passwd",
            "../outside.ino",
            "/etc/passwd",
            "/tmp/bad\0path.ino",
        ] {
            assert!(
                validate_safe_user_path(bad, false).is_err(),
                "Expected validate_safe_user_path('{bad}') to fail"
            );
            assert!(
                read_file_content(bad.to_string()).await.is_err(),
                "Expected read_file_content('{bad}') to fail"
            );
            assert!(
                write_file_content(bad.to_string(), "// pwn".to_string())
                    .await
                    .is_err(),
                "Expected write_file_content('{bad}') to fail"
            );
        }

        // 2. agent_tools resolve_sandboxed_path + execute_agent_tool
        for escape_req in [
            "../../etc/passwd",
            "../outside.ino",
            "escape_file.ino",
            "escape_dir/secret.ino",
            "foo\0bar.ino",
        ] {
            assert!(
                resolve_sandboxed_path(sketch_dir, escape_req, false).is_err(),
                "resolve_sandboxed_path must reject '{escape_req}'"
            );
            let state = flashcode_lib::state::AppState::new();
            let sketch_dir_str = sketch_dir.to_string_lossy();
            let ctx = flashcode_lib::extensions::ToolExecContext {
                state: &state,
                sketch_dir: &sketch_dir_str,
                fqbn: None,
                app: None,
                window_label: None,
            };
            let read_out = provider()
                .execute_agent_tool_with_cancel(
                    ctx,
                    "read_file",
                    &serde_json::json!({ "path": escape_req }).to_string(),
                    flashcode_lib::engine::process::ProcessCancel::none(),
                )
                .await;
            assert!(
                read_out.as_ref().map(|r| !r.success).unwrap_or(true),
                "read_file must reject '{escape_req}', got: {read_out:?}"
            );

            let edit_out = provider()
                .execute_agent_tool_with_cancel(
                    ctx,
                    "propose_file_edit",
                    &serde_json::json!({
                        "path": escape_req,
                        "new_content": "// injected",
                        "reason": "fuzz"
                    })
                    .to_string(),
                    flashcode_lib::engine::process::ProcessCancel::none(),
                )
                .await;
            assert!(
                edit_out.as_ref().map(|r| !r.success).unwrap_or(true),
                "propose_file_edit must reject '{escape_req}', got: {edit_out:?}"
            );
        }

        // 3. scan_sketch_pins must ignore escaping symlinks (0 external usages/diagnostics)
        let pin_report = scan_sketch_pins(
            sketch_dir.to_string_lossy().as_ref(),
            "esp32:esp32:esp32cam",
        )
        .expect("scan_sketch_pins returns cleanly on symlink-containing workspace");
        assert!(
            pin_report.usages.is_empty() && pin_report.diagnostics.is_empty(),
            "scan_sketch_pins leaked data through escaping symlink: {:?}",
            pin_report
        );

        // 4. Shell metacharacter injection tests across git_commit & ToolchainEngine
        let marker = std::env::temp_dir().join("fc_p4_shell_pwned");
        let _ = fs::remove_file(&marker);
        let payload = format!("test; touch {} && $(whoami)", marker.display());

        let _ = git_init_repo(sketch_dir.to_string_lossy().as_ref()).await;
        configure_test_git_user(sketch_dir);
        let safe_ino = sketch_dir.join("main.ino");
        fs::write(&safe_ino, "void setup(){}\nvoid loop(){}\n").unwrap();
        let _ = git_stage_files(
            sketch_dir.to_string_lossy().as_ref(),
            vec!["main.ino".into()],
        )
        .await;
        let commit_res = git_commit(sketch_dir.to_string_lossy().as_ref(), payload.clone()).await;
        assert!(
            commit_res.is_ok(),
            "Commit message with shell metacharacters should succeed safely as literal text"
        );
        assert!(
            !marker.exists(),
            "git_commit interpreted shell metacharacters!"
        );

        let engine = ToolchainEngine::new();
        let _ = engine
            .compile(
                &safe_ino,
                &format!("arduino:avr:nano:cpu={}", payload),
                None,
                None,
                "verify",
            )
            .await;
        assert!(
            !marker.exists(),
            "ToolchainEngine interpreted shell metacharacters!"
        );
        println!("[HIL P4-SEC-01] All path traversal, symlink escape, and shell injection checks blocked cleanly");
    }
}

// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use super::create_temp_sketch_dir;
use crate::engine::agent_tools::execute_agent_tool_with_context;
use crate::state::AppState;
use std::fs;

#[tokio::test]
async fn apply_patch_supports_search_replace_unified_diff_rollback_and_sandbox() {
    let root = create_temp_sketch_dir("apply_patch");
    let root_str = root.to_string_lossy().to_string();
    let target = root.join("main.ino");
    let initial = "const int LED_PIN = 2;\nvoid setup() {\n  pinMode(LED_PIN, OUTPUT);\n}\nvoid loop() {\n  digitalWrite(LED_PIN, HIGH);\n}\n";
    fs::write(&target, initial).unwrap();

    let state = AppState::new();

    // 1. Search/replace block
    let sr_args = serde_json::json!({
        "path": "main.ino",
        "patch": "<<<<<<< SEARCH\nconst int LED_PIN = 2;\n=======\nconst int LED_PIN = 13;\n>>>>>>> REPLACE",
        "summary": "Change LED_PIN to 13",
        "auto_apply": true
    });
    let sr_res = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &sr_args.to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("search/replace patch");
    assert_eq!(sr_res.output["success"], true);
    assert_eq!(sr_res.output["applied"], true);
    assert_eq!(sr_res.output["hunksApplied"], 1);
    assert!(fs::read_to_string(&target)
        .unwrap()
        .contains("const int LED_PIN = 13;"));

    // 2. Unified diff hunk
    let ud_args = serde_json::json!({
        "path": "main.ino",
        "patch": "--- a/main.ino\n+++ b/main.ino\n@@ -5,3 +5,3 @@\n void loop() {\n-  digitalWrite(LED_PIN, HIGH);\n+  digitalWrite(LED_PIN, LOW);\n }\n",
        "summary": "Set LED LOW in loop",
        "auto_apply": true
    });
    let ud_res = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &ud_args.to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("unified diff patch");
    assert_eq!(ud_res.output["applied"], true);
    assert_eq!(ud_res.output["hunksApplied"], 1);
    let after_ud = fs::read_to_string(&target).unwrap();
    assert!(after_ud.contains("digitalWrite(LED_PIN, LOW);"));

    // 3. Rollback on missing search text (multi-hunk: 1st matches, 2nd fails -> file untouched)
    let rollback_args = serde_json::json!({
        "path": "main.ino",
        "edits": [
            { "old_text": "const int LED_PIN = 13;", "new_text": "const int LED_PIN = 99;" },
            { "old_text": "NON_EXISTENT_SYMBOL", "new_text": "REPLACED" }
        ],
        "summary": "Should roll back completely",
        "auto_apply": true
    });
    let rollback_err = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &rollback_args.to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await;
    assert!(rollback_err.is_err());
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        after_ud,
        "file must remain untouched when any hunk fails"
    );

    // 3b. Plan & Review staging (auto_apply: false) must not touch the file,
    // but must return both original and patched content for diff approval.
    let stage_args = serde_json::json!({
        "path": "main.ino",
        "edits": [
            { "old_text": "const int LED_PIN = 13;", "new_text": "const int LED_PIN = 7;" }
        ],
        "summary": "Stage LED pin change",
        "auto_apply": false
    });
    let stage_res = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &stage_args.to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("staged patch");
    assert_eq!(stage_res.output["applied"], false);
    assert_eq!(stage_res.output["staged"], true);
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        after_ud,
        "staged patch must not modify the file"
    );
    assert!(stage_res.output["newContent"]
        .as_str()
        .unwrap()
        .contains("const int LED_PIN = 7;"));
    assert!(stage_res.output["originalContent"]
        .as_str()
        .unwrap()
        .contains("const int LED_PIN = 13;"));

    // 4. Path traversal rejection
    let traversal_args = serde_json::json!({
        "path": "../outside.ino",
        "edits": [{ "old_text": "", "new_text": "// hacked" }],
        "summary": "Attempt traversal"
    });
    let traversal_err = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &traversal_args.to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await;
    assert!(traversal_err.is_err());

    // 5. Symlink escape rejection (Unix)
    #[cfg(unix)]
    {
        let outside_dir = create_temp_sketch_dir("apply_patch_outside");
        let outside_file = outside_dir.join("secret.h");
        fs::write(&outside_file, "// secret\n").unwrap();
        let link_path = root.join("escape.h");
        std::os::unix::fs::symlink(&outside_file, &link_path).unwrap();

        let symlink_args = serde_json::json!({
            "path": "escape.h",
            "edits": [{ "old_text": "// secret", "new_text": "// pwned" }],
            "summary": "Attempt symlink escape"
        });
        let symlink_err = execute_agent_tool_with_context(
            &state,
            "apply_patch",
            &symlink_args.to_string(),
            &root_str,
            None,
            None,
            None,
        )
        .await;
        assert!(symlink_err.is_err());
        assert_eq!(fs::read_to_string(&outside_file).unwrap(), "// secret\n");
        let _ = fs::remove_dir_all(&outside_dir);
    }

    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn apply_patch_hardening_dry_run_noop_mismatch_verify_and_envelope() {
    let root = create_temp_sketch_dir("patch_hardening");
    let root_str = root.to_string_lossy().to_string();
    let target = root.join("main.ino");
    let original = "const int PIN = 2;\nvoid setup() {\n  pinMode(PIN, OUTPUT);\n}\nvoid loop() {\n  delay(100);\n  delay(100);\n}\n";
    fs::write(&target, original).unwrap();

    let state = AppState::new();

    // 1. dry_run validates without modifying disk
    let dry_res = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &serde_json::json!({
            "path": "main.ino",
            "edits": [{ "old_text": "const int PIN = 2;", "new_text": "const int PIN = 13;" }],
            "summary": "Dry run pin change",
            "auto_apply": true,
            "dry_run": true
        })
        .to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("dry_run patch");
    assert_eq!(dry_res.output["dryRun"], true);
    assert_eq!(dry_res.output["applied"], false);
    assert_eq!(dry_res.output["changed"], true);
    assert_eq!(fs::read_to_string(&target).unwrap(), original);
    assert!(dry_res.envelope.as_ref().unwrap().ok);

    // 2. no-op detection
    let noop_res = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &serde_json::json!({
            "path": "main.ino",
            "edits": [{ "old_text": "const int PIN = 2;", "new_text": "const int PIN = 2;" }],
            "summary": "No-op edit",
            "auto_apply": true
        })
        .to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("noop patch");
    assert_eq!(noop_res.output["noOp"], true);
    assert_eq!(noop_res.output["changed"], false);
    assert_eq!(noop_res.output["applied"], false);
    assert!(noop_res
        .envelope
        .as_ref()
        .unwrap()
        .summary
        .contains("no-op"));

    // 3. context-mismatch reporting surfaces closest lines
    let mismatch_err = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &serde_json::json!({
            "path": "main.ino",
            "edits": [{ "old_text": "void setup() {\n  pinMode(PIN, INPUT);\n}", "new_text": "void setup() {}" }],
            "summary": "Mismatch test",
            "auto_apply": true
        })
        .to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect_err("mismatch must fail");
    assert!(mismatch_err.contains("Closest context in 'main.ino'"));
    assert!(mismatch_err.contains("pinMode(PIN, OUTPUT)"));

    // 4. ambiguity reports line numbers
    let ambig_err = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &serde_json::json!({
            "path": "main.ino",
            "edits": [{ "old_text": "  delay(100);", "new_text": "  delay(200);" }],
            "summary": "Ambiguous test",
            "auto_apply": true
        })
        .to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect_err("ambiguous hunk must fail");
    assert!(ambig_err.contains("at line(s) 6, 7"));

    // 5. verify: true without FQBN skips cleanly without failing patch
    let verify_skip = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        &serde_json::json!({
            "path": "main.ino",
            "edits": [{ "old_text": "const int PIN = 2;", "new_text": "const int PIN = 4;" }],
            "summary": "Apply with verify",
            "auto_apply": true,
            "verify": true
        })
        .to_string(),
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("patch with verify and no fqbn");
    assert_eq!(verify_skip.output["applied"], true);
    assert_eq!(verify_skip.output["verification"]["compiled"], false);
    assert!(verify_skip.output["verification"]["skippedReason"]
        .as_str()
        .unwrap()
        .contains("No board FQBN"));

    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn rejects_creating_duplicate_top_level_ino_files() {
    let root = create_temp_sketch_dir("duplicate_ino_guard");
    let root_str = root.to_string_lossy().to_string();
    fs::write(root.join("main.ino"), "void setup() {}\nvoid loop() {}\n").unwrap();
    let state = AppState::new();

    let patch_dup = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        r#"{"path":"firmware.ino","patch":"<<<<<<< SEARCH\n=======\nvoid setup() {}\nvoid loop() {}\n>>>>>>> REPLACE","summary":"create duplicate","auto_apply":true}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await;
    let err = patch_dup.expect_err("creating a second root .ino via apply_patch must fail");
    assert!(
        err.contains("main.ino"),
        "error should point to primary sketch: {err}"
    );
    assert!(!root.join("firmware.ino").exists());

    let propose_dup = execute_agent_tool_with_context(
        &state,
        "propose_file_edit",
        r#"{"path":"firmware.ino","new_content":"void setup() {}\n","summary":"create duplicate","auto_apply":true}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await;
    let err = propose_dup.expect_err("creating a second root .ino via propose_file_edit must fail");
    assert!(
        err.contains("main.ino"),
        "error should point to primary sketch: {err}"
    );
    assert!(!root.join("firmware.ino").exists());

    // Non-root .ino files, other allowed files, and edits to the existing primary .ino remain allowed.
    let nested = execute_agent_tool_with_context(
        &state,
        "apply_patch",
        r#"{"path":"src/helper.ino","patch":"<<<<<<< SEARCH\n=======\nint helper() { return 1; }\n>>>>>>> REPLACE","summary":"nested file","auto_apply":true}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("nested .ino should be allowed");
    assert_eq!(nested.output["applied"], true);

    let header = execute_agent_tool_with_context(
        &state,
        "propose_file_edit",
        r##"{"path":"pins.h","new_content":"#define LED 2\n","summary":"add header","auto_apply":true}"##,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("header should be allowed");
    assert_eq!(header.output["applied"], true);

    let edit_existing = execute_agent_tool_with_context(
        &state,
        "propose_file_edit",
        r#"{"path":"main.ino","new_content":"void setup() {}\nvoid loop() { delay(1); }\n","summary":"edit primary","auto_apply":true}"#,
        &root_str,
        None,
        None,
        None,
    )
    .await
    .expect("editing existing primary .ino should be allowed");
    assert_eq!(edit_existing.output["applied"], true);

    let _ = fs::remove_dir_all(&root);
}

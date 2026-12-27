use super::*;

#[test]
fn prepare_sketch_path_rejects_traversal_and_non_sketch_files() {
    let win = "test_prep_reject_unit";
    let res_backslash = prepare_sketch_path(
        Some("void setup(){} void loop(){}".into()),
        None,
        Some(vec![SketchFilePayload {
            name: "..\\evil.ino".into(),
            content: "bad".into(),
        }]),
        Some(win),
    );
    assert!(matches!(res_backslash, Err(AppError::InvalidInput(_))));

    let res_yaml = prepare_sketch_path(
        Some("void setup(){} void loop(){}".into()),
        None,
        Some(vec![SketchFilePayload {
            name: "sketch.yaml".into(),
            content: "profiles: {}".into(),
        }]),
        Some(win),
    );
    assert!(matches!(res_yaml, Err(AppError::InvalidInput(_))));

    let res_dotfile = prepare_sketch_path(
        Some("void setup(){} void loop(){}".into()),
        None,
        Some(vec![SketchFilePayload {
            name: ".env".into(),
            content: "SECRET=1".into(),
        }]),
        Some(win),
    );
    assert!(matches!(res_dotfile, Err(AppError::InvalidInput(_))));

    let _ = std::fs::remove_dir_all(ToolchainEngine::get_staging_dir(win));
}

#[test]
fn prepare_sketch_path_preserves_mtime_when_unchanged_and_deletes_stale_files() {
    let win = "test_prep_mtime_unit";
    let _ = std::fs::remove_dir_all(ToolchainEngine::get_staging_dir(win));
    let f = |n: &str, c: &str| SketchFilePayload {
        name: n.into(),
        content: c.into(),
    };
    let main = prepare_sketch_path(
        Some("void setup(){} void loop(){}".into()),
        None,
        Some(vec![
            f("helper.h", "int x = 1;"),
            f("stale.cpp", "int old;"),
        ]),
        Some(win),
    )
    .unwrap();
    let (helper, stale) = (
        main.parent().unwrap().join("helper.h"),
        main.parent().unwrap().join("stale.cpp"),
    );
    assert!(helper.is_file() && stale.is_file());
    let m_t1 = std::fs::metadata(&main).unwrap().modified().unwrap();
    let h_t1 = std::fs::metadata(&helper).unwrap().modified().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(25));
    let main2 = prepare_sketch_path(
        Some("void setup(){} void loop(){}".into()),
        None,
        Some(vec![f("helper.h", "int x = 1;")]),
        Some(win),
    )
    .unwrap();
    assert_eq!(main, main2);
    assert_eq!(std::fs::metadata(&main2).unwrap().modified().unwrap(), m_t1);
    assert_eq!(
        std::fs::metadata(&helper).unwrap().modified().unwrap(),
        h_t1
    );
    assert!(!stale.exists());

    let _ = std::fs::remove_dir_all(ToolchainEngine::get_staging_dir(win));
}

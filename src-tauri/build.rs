const WINDOWS_APP_MANIFEST: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
    </windowsSettings>
  </application>
</assembly>
"#;

fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();

    // `tauri_build` only links its compiled manifest resource into `bin` targets,
    // leaving unit-test binaries without Common Controls v6 (`TaskDialogIndirect`
    // -> `0xc0000139` on Windows). On Windows MSVC, let `tauri_build` emit icon
    // and version resources without a manifest and embed the manifest uniformly
    // across all linked targets (binaries, cdylibs, unit tests, integration tests).
    if target_os == "windows" && target_env == "msvc" {
        let attributes = tauri_build::Attributes::new()
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
        tauri_build::try_build(attributes).expect("failed to run tauri build script");

        if let Ok(out_dir) = std::env::var("OUT_DIR") {
            let manifest_path = std::path::PathBuf::from(out_dir).join("flashcode-app.manifest");
            std::fs::write(&manifest_path, WINDOWS_APP_MANIFEST)
                .expect("failed to write Windows application manifest");
            println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
            println!(
                "cargo:rustc-link-arg=/MANIFESTINPUT:{}",
                manifest_path.display()
            );
        }
    } else {
        tauri_build::build();
    }
}

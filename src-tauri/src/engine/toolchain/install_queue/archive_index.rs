use crate::engine::library_manager::catalog::compare_versions;
use std::path::{Component, Path};

#[derive(Debug, Clone)]
pub(crate) struct ArchiveDownloadSpec {
    pub url: String,
    pub file_name: String,
    pub expected_sha256: Option<String>,
    pub expected_size: Option<u64>,
}

fn current_arduino_host_triples() -> &'static [&'static str] {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        &["x86_64-mingw32", "i686-mingw32", "x86_64-pc-windows-msvc"]
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        &[
            "arm64-mingw32",
            "aarch64-pc-windows-msvc",
            "x86_64-mingw32",
            "i686-mingw32",
        ]
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        &["x86_64-pc-linux-gnu", "x86_64-linux-gnu"]
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    {
        &["aarch64-linux-gnu", "arm64-linux-gnu"]
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        &[
            "arm64-apple-darwin",
            "aarch64-apple-darwin",
            "x86_64-apple-darwin",
        ]
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        &["x86_64-apple-darwin"]
    }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64")
    )))]
    {
        &[]
    }
}

fn parse_sha256_field(checksum: Option<&str>) -> Option<String> {
    checksum
        .and_then(|s| s.strip_prefix("SHA-256:").or(Some(s)))
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()))
}

pub(crate) fn is_safe_archive_file_name(name: &str) -> bool {
    if name.is_empty() || name.contains(['/', '\\', '\0']) {
        return false;
    }
    let mut components = Path::new(name).components();
    matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none()
}

fn parse_archive_spec(entry: &serde_json::Value) -> Option<ArchiveDownloadSpec> {
    let url = entry.get("url").and_then(|v| v.as_str())?;
    let file_name = entry.get("archiveFileName").and_then(|v| v.as_str())?;
    if !is_safe_archive_file_name(file_name) {
        return None;
    }
    Some(ArchiveDownloadSpec {
        url: url.to_string(),
        file_name: file_name.to_string(),
        expected_sha256: parse_sha256_field(entry.get("checksum").and_then(|v| v.as_str())),
        expected_size: entry.get("size").and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        }),
    })
}

fn select_target_platform<'a>(
    platforms: &'a [serde_json::Value],
    arch: &str,
    requested_version: Option<&str>,
) -> Option<(&'a serde_json::Value, String)> {
    let matching: Vec<(&serde_json::Value, &str)> = platforms
        .iter()
        .filter(|pl| pl.get("architecture").and_then(|a| a.as_str()) == Some(arch))
        .filter_map(|pl| {
            let ver = pl
                .get("version")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())?;
            Some((pl, ver))
        })
        .collect();

    if let Some(req_ver) = requested_version.map(str::trim).filter(|v| !v.is_empty()) {
        return matching
            .into_iter()
            .find(|(_, ver)| *ver == req_ver)
            .map(|(pl, ver)| (pl, ver.to_string()));
    }

    let stable: Vec<(&serde_json::Value, &str)> = matching
        .iter()
        .copied()
        .filter(|(_, ver)| !ver.contains('-'))
        .collect();
    let pool = if stable.is_empty() {
        &matching
    } else {
        &stable
    };
    pool.iter()
        .copied()
        .max_by(|(_, a), (_, b)| compare_versions(a, b))
        .map(|(pl, ver)| (pl, ver.to_string()))
}

pub(crate) fn collect_archives_from_index(
    index_json: &serde_json::Value,
    packager: &str,
    arch: &str,
    requested_version: Option<&str>,
) -> Option<(String, Vec<ArchiveDownloadSpec>)> {
    let packages = index_json.get("packages").and_then(|v| v.as_array())?;
    let pkg = packages
        .iter()
        .find(|p| p.get("name").and_then(|n| n.as_str()) == Some(packager))?;
    let platforms = pkg.get("platforms").and_then(|v| v.as_array())?;
    let (plat, resolved_version) = select_target_platform(platforms, arch, requested_version)?;

    let mut out = Vec::new();
    if let Some(spec) = parse_archive_spec(plat) {
        out.push(spec);
    }

    let host_triples = current_arduino_host_triples();
    if let (Some(deps), Some(tools)) = (
        plat.get("toolsDependencies").and_then(|v| v.as_array()),
        pkg.get("tools").and_then(|v| v.as_array()),
    ) {
        for dep in deps {
            let Some(t_name) = dep.get("name").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(t_ver) = dep.get("version").and_then(|v| v.as_str()) else {
                continue;
            };
            let tool_packager = dep
                .get("packager")
                .and_then(|v| v.as_str())
                .unwrap_or(packager);
            let search_pkg = packages
                .iter()
                .find(|p| p.get("name").and_then(|n| n.as_str()) == Some(tool_packager));
            let tool_list = search_pkg
                .and_then(|p| p.get("tools").and_then(|v| v.as_array()))
                .unwrap_or(tools);
            let Some(tool_obj) = tool_list.iter().find(|t| {
                t.get("name").and_then(|n| n.as_str()) == Some(t_name)
                    && t.get("version").and_then(|v| v.as_str()) == Some(t_ver)
            }) else {
                continue;
            };
            let Some(systems) = tool_obj.get("systems").and_then(|v| v.as_array()) else {
                continue;
            };
            let matched_sys = host_triples.iter().find_map(|triple| {
                systems
                    .iter()
                    .find(|s| s.get("host").and_then(|h| h.as_str()) == Some(*triple))
            });
            if let Some(spec) = matched_sys.and_then(parse_archive_spec) {
                out.push(spec);
            }
        }
    }

    if out.is_empty() {
        None
    } else {
        Some((resolved_version, out))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_triples_non_empty_on_supported_targets() {
        #[cfg(any(
            all(
                target_os = "linux",
                any(target_arch = "x86_64", target_arch = "aarch64")
            ),
            all(
                target_os = "windows",
                any(target_arch = "x86_64", target_arch = "aarch64")
            ),
            all(
                target_os = "macos",
                any(target_arch = "x86_64", target_arch = "aarch64")
            )
        ))]
        assert!(!current_arduino_host_triples().is_empty());
    }
}

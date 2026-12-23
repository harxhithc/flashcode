/**
 * FlashCode Shared API Types
 * Canonical TypeScript definitions matching server request/response shapes.
 */

export interface BuildResult {
  success: boolean;
  elapsed_ms: number;
  stdout: string;
  stderr: string;
  ccache_used: boolean;
  cached_build: boolean;
}

export interface MissingLibraryInfo {
  header: string;
  suggested_library: string;
  description: string;
  auto_installable?: boolean;
}

/** Mirrors Rust `SketchFileInfo` (`commands/fs.rs`). */
export interface SketchFile {
  name: string;
  path: string;
  content: string;
}

/** Mirrors Rust `SketchbookFileItem` (`commands/fs.rs`). */
export interface SketchbookFileItem {
  name: string;
  path: string;
  is_main: boolean;
}

/** Mirrors Rust `SketchbookEntry` (`commands/fs.rs`). */
export interface SketchbookEntry {
  name: string;
  dir_path: string;
  main_file: string;
  files: SketchbookFileItem[];
  modified: number;
}

/** Mirrors Rust `SketchbookResponse` (`commands/fs.rs`). */
export interface SketchbookResponse {
  sketchbook_dir: string;
  sketches: SketchbookEntry[];
}

/** Mirrors Rust `SketchFilesResult` (`commands/fs.rs`). */
export interface SketchFilesResult {
  success: boolean;
  sketch_dir?: string;
  dir_name?: string;
  primary_file_name?: string;
  primary_file_path?: string;
  active_file_path?: string;
  files: SketchFile[];
  error?: string;
}

/** Mirrors Rust `ErrorTranslationResponse` (`engine/ai/mod.rs`). */
export interface ErrorTranslationResponse {
  explanation: string;
  suggested_fix: string;
  line_number?: number;
  file_name?: string;
  action_kind?: "switch_board" | "install_library" | "install_core" | "code_fix" | "info";
  action_target?: string;
  action_label?: string;
}

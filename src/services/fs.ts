import { invokeCommand } from "./ipc.ts";
import { getErrorMessage, isTauri, safeFetchJson } from "./utils.ts";
import type {
  SketchbookResponse,
  SketchFile,
  SketchFilesResult,
} from "../types/api.ts";
import { DEFAULT_SKETCH } from "./sketchFiles.ts";
import { getBaseName, getDirName, joinPath } from "./pathUtils.ts";
import { logger } from "./logger.ts";

export interface OpenFileResult {
  success?: boolean;
  canceled?: boolean;
  fallback?: boolean;
  path?: string;
  name?: string;
  content?: string;
  error?: string;
}

export interface SaveFileResult {
  success?: boolean;
  canceled?: boolean;
  fallback?: boolean;
  path?: string;
  name?: string;
  error?: string;
}

export interface ExampleItem {
  name: string;
  category: string;
  dirPath: string;
  inoPath: string;
  content?: string;
}

export interface ExampleCategory {
  name: string;
  examples: ExampleItem[];
}

export interface ExampleGroup {
  id: string;
  title: string;
  categories: ExampleCategory[];
  totalCount: number;
}

export interface ExamplesResponse {
  success: boolean;
  groups: ExampleGroup[];
  total: number;
  error?: string;
}

interface AdjacentSketchFilesPayload {
  success: boolean;
  sketch_dir?: string;
  dir_name?: string;
  primary_file_name?: string;
  primary_file_path?: string;
  active_file_path?: string;
  files?: SketchFile[];
  error?: string;
}

// Fallback HTML file picker for web/headless/non-zenity environments
function openHtmlFileInput(): Promise<OpenFileResult> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".ino,.cpp,.h,.c,.hpp,.flashcode,.flash,.pde";
    input.style.display = "none";

    input.onchange = async () => {
      if (input.files && input.files.length > 0) {
        const file = input.files[0];
        if (!file) {
          resolve({ success: false, canceled: true });
          return;
        }
        try {
          const content = await file.text();
          resolve({
            success: true,
            canceled: false,
            path: file.name,
            name: file.name,
            content,
          });
        } catch (e: unknown) {
          resolve({
            success: false,
            canceled: false,
            error: getErrorMessage(e),
          });
        }
      } else {
        resolve({ canceled: true });
      }
      document.body.removeChild(input);
    };

    input.oncancel = () => {
      resolve({ canceled: true });
      document.body.removeChild(input);
    };

    document.body.appendChild(input);
    input.click();
  });
}

// Fallback browser download for save-as and exports
export function triggerBrowserDownload(fileName: string, content: string | Blob): SaveFileResult {
  try {
    const blob =
      typeof content === "string"
        ? new Blob([content], { type: "text/plain;charset=utf-8" })
        : content;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return { success: true, name: fileName, path: fileName };
  } catch (e: unknown) {
    return { success: false, error: getErrorMessage(e) };
  }
}

export async function getSketchbook(): Promise<SketchbookResponse> {
  if (isTauri()) {
    try {
      const res = await invokeCommand<SketchbookResponse>("get_sketchbook_sketches");
      if (res && res.sketches) return res;
    } catch (err: unknown) {
      logger.warn("fs", "get_sketchbook_sketches failed", err);
    }
    return { sketchbook_dir: "~/Arduino", sketches: [] };
  }

  try {
    const res = await fetch("/api/sketchbook");
    const data = await safeFetchJson<SketchbookResponse>(res);
    if (data) return data;
  } catch (err: unknown) {
    logger.warn("fs", "preview sketchbook request failed", err);
  }

  return { sketchbook_dir: "~/Arduino", sketches: [] };
}

export async function createSketchbookSketch(
  name?: string
): Promise<{ success: boolean; name: string; dir_path: string; main_file: string; content: string }> {
  if (isTauri()) {
    try {
      const res = await invokeCommand<{
        success: boolean;
        name: string;
        dir_path: string;
        main_file: string;
        content: string;
      }>("create_sketchbook_sketch", { sketchName: name || null });
      if (res && res.success) return res;
    } catch (err: unknown) {
      logger.warn("fs", "create_sketchbook_sketch failed", err);
    }
  }

  const defaultName = name || `sketch_${Date.now()}`;
  return {
    success: true,
    name: defaultName,
    dir_path: defaultName,
    main_file: `${defaultName}.ino`,
    content: DEFAULT_SKETCH,
  };
}

export async function addSketchFile(
  dirPath: string,
  fileName: string,
  content: string = ""
): Promise<{ success: boolean; path: string; name: string; content: string; error?: string }> {
  const fullPath = joinPath(dirPath, fileName);
  if (isTauri()) {
    try {
      await invokeCommand("write_file_content", { path: fullPath, content });
      return { success: true, path: fullPath, name: fileName, content };
    } catch (err: unknown) {
      const message = getErrorMessage(err);
      logger.warn("fs", `addSketchFile failed for ${fullPath}`, err);
      return { success: false, path: fullPath, name: fileName, content, error: message };
    }
  }

  return {
    success: false,
    path: fullPath,
    name: fileName,
    content,
    error: "Unable to create sketch file outside the FlashCode desktop runtime.",
  };
}

export async function openFileDialog(): Promise<OpenFileResult> {
  if (isTauri()) {
    try {
      return await invokeCommand<OpenFileResult>("open_file_dialog");
    } catch (err: unknown) {
      logger.warn("fs", "open_file_dialog invoke failed", err);
      return { success: false, canceled: true, error: getErrorMessage(err) };
    }
  }

  return await openHtmlFileInput();
}

export async function saveAsDialog(currentName: string, content: string): Promise<SaveFileResult> {
  if (isTauri()) {
    try {
      return await invokeCommand<SaveFileResult>("save_as_dialog", {
        currentName: currentName || null,
        content: content || "",
      });
    } catch (err: unknown) {
      logger.warn("fs", "save_as_dialog invoke failed", err);
      return { success: false, error: getErrorMessage(err) };
    }
  }

  return triggerBrowserDownload(currentName || "sketch.ino", content);
}

export async function saveFileDirect(filePath: string, content: string): Promise<SaveFileResult> {
  const fallbackName = getBaseName(filePath);
  if (isTauri()) {
    try {
      await invokeCommand("write_file_content", { path: filePath, content });
      return { success: true, path: filePath, name: fallbackName || "sketch.ino" };
    } catch (err: unknown) {
      return { success: false, path: filePath, error: getErrorMessage(err) };
    }
  }

  return {
    success: false,
    path: filePath,
    name: fallbackName || "sketch.ino",
    error: "Unable to write file outside the FlashCode desktop runtime.",
  };
}

export async function getAdjacentSketchFiles(filePath: string): Promise<SketchFilesResult> {
  // Built-in bundled example sketches
  if (filePath.startsWith("builtin/")) {
    const { BUILTIN_EXAMPLES_DATA } = await import("./builtinExamples.ts");
    const content = BUILTIN_EXAMPLES_DATA[filePath] || "";
    const name = getBaseName(filePath) || "sketch.ino";
    return {
      success: true,
      sketch_dir: getDirName(filePath),
      dir_name: "builtin",
      primary_file_name: name,
      primary_file_path: filePath,
      active_file_path: filePath,
      files: [{ name, path: filePath, content }],
    };
  }

  if (isTauri()) {
    try {
      const res = await invokeCommand<AdjacentSketchFilesPayload>("get_adjacent_sketch_files", {
        filePath,
      });
      if (res && res.success) {
        return {
          success: true,
          ...(res.sketch_dir !== undefined ? { sketch_dir: res.sketch_dir } : {}),
          ...(res.dir_name !== undefined ? { dir_name: res.dir_name } : {}),
          ...(res.primary_file_name !== undefined
            ? { primary_file_name: res.primary_file_name }
            : {}),
          ...(res.primary_file_path !== undefined
            ? { primary_file_path: res.primary_file_path }
            : {}),
          ...(res.active_file_path !== undefined
            ? { active_file_path: res.active_file_path }
            : {}),
          files: res.files ?? [],
          ...(res.error !== undefined ? { error: res.error } : {}),
        };
      }
    } catch (err: unknown) {
      logger.warn("fs", "get_adjacent_sketch_files failed", err);
    }
    return { success: false, files: [], error: "Unable to read adjacent files" };
  }

  return { success: false, files: [], error: "Unable to read adjacent files" };
}

export async function readFileDirect(
  filePath: string
): Promise<{ success: boolean; content: string; name: string; error?: string }> {
  const name = getBaseName(filePath) || "sketch.ino";
  // Built-in bundled example sketches
  if (filePath.startsWith("builtin/")) {
    const { BUILTIN_EXAMPLES_DATA } = await import("./builtinExamples.ts");
    const content = BUILTIN_EXAMPLES_DATA[filePath];
    if (content !== undefined) {
      return { success: true, content, name };
    }
  }

  if (isTauri()) {
    try {
      const content = await invokeCommand<string>("read_file_content", { path: filePath });
      return { success: true, content, name };
    } catch (err: unknown) {
      return { success: false, content: "", name, error: getErrorMessage(err) };
    }
  }

  return { success: false, content: "", name, error: "File not accessible" };
}

export async function getExamples(): Promise<ExamplesResponse> {
  if (!isTauri()) {
    try {
      const res = await fetch("/api/examples");
      const data = await safeFetchJson<ExamplesResponse>(res);
      if (data && Array.isArray(data.groups) && data.groups.length > 0) {
        return data;
      }
    } catch (err: unknown) {
      logger.warn("fs", "preview examples request failed", err);
    }
  }

  const { getBuiltinExamples } = await import("./builtinExamples.ts");
  return getBuiltinExamples();
}

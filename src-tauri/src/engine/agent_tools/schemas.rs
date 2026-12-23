// Copyright 2026 harxhithc. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-FlashCode-Proprietary
// See LICENSE-PROPRIETARY in the repository root for license terms.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDefinition {
    pub name: String,
    pub description: String,
    pub parameters: serde_json::Value,
}

/// Returns the provider-agnostic JSON Schema registry for all Flash Agent tools.
pub fn agent_tool_definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "read_file".to_string(),
            description: "Read up to 120 lines of a sketch file or installed Arduino library header. Prefer start_line/end_line for targeted reads. For libraries, resolve the path with find_files or read_library_header instead of guessing absolute paths.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Relative sketch path or absolute Arduino library header path."
                    },
                    "start_line": {
                        "type": "integer",
                        "description": "Optional 1-based start line."
                    },
                    "end_line": {
                        "type": "integer",
                        "description": "Optional 1-based end line."
                    }
                },
                "required": ["path"]
            }),
        },
        ToolDefinition {
            name: "list_workspace_files".to_string(),
            description: "List sketch source/config files in the active sketch directory.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        ToolDefinition {
            name: "search_workspace".to_string(),
            description: "Case-insensitive search for a symbol/text across the sketch or inside a specific file/library header (`path`), returning line numbers and snippets.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Text or symbol name to search for."
                    },
                    "path": {
                        "type": "string",
                        "description": "Optional file or Arduino library header path to search inside."
                    },
                    "scope": {
                        "type": "string",
                        "enum": ["workspace", "libraries", "all"],
                        "description": "When path is omitted, search this scope. Defaults to 'workspace'; use 'all' to include installed libraries."
                    }
                },
                "required": ["query"]
            }),
        },
        ToolDefinition {
            name: "find_files".to_string(),
            description: "Find files by name or glob across the sketch, installed user libraries, and Arduino core packages. Use this instead of guessing absolute filesystem paths. Examples: 'SX1278.h', '*.h', 'RadioLib/*.h'.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "pattern": {
                        "type": "string",
                        "description": "Filename or glob pattern, e.g. 'SX1278.h' or '*Radio*'."
                    },
                    "scope": {
                        "type": "string",
                        "enum": ["workspace", "libraries", "all"],
                        "description": "Search scope. Defaults to 'all'."
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum results (1..=50, default 20)."
                    }
                },
                "required": ["pattern"]
            }),
        },
        ToolDefinition {
            name: "find_symbol".to_string(),
            description: "Locate declarations/definitions of a class, method, function, or macro across the sketch and installed libraries. Supports 'Class::method' (e.g. 'SX1278::begin'). Returns file, line, snippet, and library version. This is the fastest way to resolve an API signature mismatch.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "symbol": {
                        "type": "string",
                        "description": "Symbol to find, optionally scoped: 'begin', 'SX1278::begin', 'class SX1278'."
                    },
                    "scope": {
                        "type": "string",
                        "enum": ["workspace", "libraries", "all"],
                        "description": "Search scope. Defaults to 'all'."
                    },
                    "kind": {
                        "type": "string",
                        "enum": ["class", "function", "method", "macro"],
                        "description": "Optional symbol kind filter."
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum matches (1..=40, default 40)."
                    }
                },
                "required": ["symbol"]
            }),
        },
        ToolDefinition {
            name: "list_libraries".to_string(),
            description: "List installed Arduino libraries with exact name, version, source (user/builtin/core), and install path. Call this before assuming a library version or location.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Optional case-insensitive name/path filter, e.g. 'RadioLib'."
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum libraries to return (1..=100, default 50)."
                    }
                },
                "required": []
            }),
        },
        ToolDefinition {
            name: "library_info".to_string(),
            description: "Inspect one installed library: version, install directory, library.properties, header files, and bundled examples. Use this before reading or patching code that depends on a library.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "Library name, e.g. 'RadioLib'."
                    }
                },
                "required": ["name"]
            }),
        },
        ToolDefinition {
            name: "read_library_header".to_string(),
            description: "Read a header from an installed library by library name and relative path (e.g. library='RadioLib', path='src/modules/SX1278/SX1278.h'). If path is omitted, the library's main header is read. Never guess absolute paths for libraries; use this tool.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "library": {
                        "type": "string",
                        "description": "Installed library name, e.g. 'RadioLib'."
                    },
                    "path": {
                        "type": "string",
                        "description": "Optional relative path inside the library, e.g. 'src/modules/SX1278/SX1278.h'."
                    },
                    "start_line": {
                        "type": "integer",
                        "description": "Optional 1-based start line."
                    },
                    "end_line": {
                        "type": "integer",
                        "description": "Optional 1-based end line."
                    }
                },
                "required": ["library"]
            }),
        },
        ToolDefinition {
            name: "library_api".to_string(),
            description: "Extract public classes, methods, exact signatures, doc comments, dependent struct/type fields (such as ConfigLoRa_t), and inline migration replacements for removed/renamed symbols from an installed library's headers.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "library": {
                        "type": "string",
                        "description": "Installed library name, e.g. 'RadioLib'."
                    },
                    "class_name": {
                        "type": "string",
                        "description": "Optional C++ class or struct name to filter (e.g. 'SX1278'). Includes inherited public members."
                    },
                    "symbol": {
                        "type": "string",
                        "description": "Optional method, function, or type name filter (e.g. 'begin', 'ConfigLoRa_t', 'SX1278::setPacketReceivedAction')."
                    },
                    "include_dependent_types": {
                        "type": "boolean",
                        "description": "Whether to resolve parameter struct/enum field definitions (default true)."
                    },
                    "include_migration": {
                        "type": "boolean",
                        "description": "Whether to always include replacement/migration hints and release-note excerpts (auto-enabled when symbol has no exact match)."
                    },
                    "from_version": {
                        "type": "string",
                        "description": "Optional previous library version to compare release notes against (e.g. '7.1.2')."
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum methods/signatures to return (1..=60, default 30)."
                    }
                },
                "required": ["library"]
            }),
        },
        ToolDefinition {
            name: "library_examples".to_string(),
            description: "Search installed library examples/ for real usage of a symbol, type, or API pattern and return focused code snippets.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "library": {
                        "type": "string",
                        "description": "Installed library name, e.g. 'RadioLib'."
                    },
                    "query": {
                        "type": "string",
                        "description": "Optional symbol or text to search for inside examples/ (e.g. 'ConfigLoRa_t', 'setIrqAction')."
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum example snippets to return (1..=20, default 5)."
                    }
                },
                "required": ["library"]
            }),
        },
        ToolDefinition {
            name: "library_migration".to_string(),
            description: "Compare an installed library's version against release notes, headers, and known API migrations to identify removed or renamed symbols (e.g. setPacketReceivedAction -> setIrqAction) and new parameter types.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "library": {
                        "type": "string",
                        "description": "Installed library name, e.g. 'RadioLib'."
                    },
                    "symbol": {
                        "type": "string",
                        "description": "Optional removed or failing symbol (e.g. 'SX1278::setPacketReceivedAction' or 'begin')."
                    },
                    "class_name": {
                        "type": "string",
                        "description": "Optional class name context (e.g. 'SX1278')."
                    },
                    "from_version": {
                        "type": "string",
                        "description": "Optional previous version to compare against (e.g. '7.1.2')."
                    }
                },
                "required": ["library"]
            }),
        },
        ToolDefinition {
            name: "apply_patch".to_string(),
            description: "Apply targeted search/replace blocks, unified diff hunks, or structured edits to a file inside the active sketch directory atomically—or create a new .h/.cpp/.c/.ino file in the same sketch folder using `edits: [{ old_text: \"\", new_text: \"...\" }]` or an empty SEARCH block. Supports dry_run validation, no-op detection, context-mismatch diagnostics, and optional automatic compile verification (verify). In Autonomous mode this applies immediately; in Plan & Review mode it stages a diff for user approval.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Relative path to the file inside the active sketch directory."
                    },
                    "patch": {
                        "type": "string",
                        "description": "Optional patch text containing <<<<<<< SEARCH\\n...\\n=======\\n...\\n>>>>>>> REPLACE blocks or unified diff @@ ... @@ hunks."
                    },
                    "edits": {
                        "type": "array",
                        "description": "Optional list of { old_text, new_text } search/replace operations applied in order.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "old_text": {
                                    "type": "string",
                                    "description": "Exact existing text to replace (must match uniquely unless creating a new file with empty old_text)."
                                },
                                "new_text": {
                                    "type": "string",
                                    "description": "Replacement text."
                                }
                            },
                            "required": ["old_text", "new_text"]
                        }
                    },
                    "summary": {
                        "type": "string",
                        "description": "Short 1-sentence summary of what changed and why."
                    },
                    "dry_run": {
                        "type": "boolean",
                        "description": "When true, validate hunks and preview the patched result without modifying disk."
                    },
                    "verify": {
                        "type": "boolean",
                        "description": "When true and applied, automatically run compile verification and attach structured diagnostics."
                    }
                },
                "required": ["path", "summary"]
            }),
        },
        ToolDefinition {
            name: "propose_file_edit".to_string(),
            description: "Create a new sketch file (such as .h, .cpp, .c, or .ino) or replace an existing file's full contents inside the active sketch directory. In Autonomous mode this applies immediately; in Plan & Review mode it stages a diff for user approval.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Relative path to the file inside the active sketch directory."
                    },
                    "new_content": {
                        "type": "string",
                        "description": "Complete updated file contents."
                    },
                    "summary": {
                        "type": "string",
                        "description": "Short 1-sentence summary of what changed and why."
                    }
                },
                "required": ["path", "new_content", "summary"]
            }),
        },
        ToolDefinition {
            name: "compile_active_sketch".to_string(),
            description: "Run an arduino-cli Verify build for the active sketch and selected board FQBN, returning success status, stdout tail, compiler stderr, and memory summary.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        ToolDefinition {
            name: "set_target_board".to_string(),
            description: "Switch the active target board FQBN (e.g. 'esp32:esp32:esp32cam' or 'arduino:avr:uno') when the request or sketch targets a different installed board. Does not upload firmware.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "fqbn": {
                        "type": "string",
                        "description": "Target board FQBN or exact board name/variant (e.g. 'esp32:esp32:esp32cam', 'arduino:avr:uno')."
                    },
                    "reason": {
                        "type": "string",
                        "description": "Short reason for switching the target board."
                    }
                },
                "required": ["fqbn"]
            }),
        },
        ToolDefinition {
            name: "search_and_install_library".to_string(),
            description: "Search for and install a missing Arduino library via arduino-cli. Requires explicit user approval unless auto-approve is enabled.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "library_name": {
                        "type": "string",
                        "description": "Name of the Arduino library to search for / install (e.g. 'Adafruit NeoPixel')."
                    }
                },
                "required": ["library_name"]
            }),
        },
        ToolDefinition {
            name: "query_attachment_chunks".to_string(),
            description: "Search the indexed datasheet/manual attachments for the most relevant passages. Returns up to 4 excerpts labelled with source file and PDF page number.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Hardware topic, register, pin or timing to look up (e.g. 'I2C timing', 'register 0x1B')."
                    },
                    "attachment_id": {
                        "type": "string",
                        "description": "Optional attachment id to restrict the search to one document. Omit to search all indexed documents."
                    },
                    "top_k": {
                        "type": "integer",
                        "description": "Maximum excerpts to return (1..=4, default 4)."
                    }
                },
                "required": ["query"]
            }),
        },
        ToolDefinition {
            name: "read_serial_snapshot".to_string(),
            description: "Read up to the last 100 lines from the active Serial Monitor ring buffer to diagnose runtime or boot issues (e.g. Guru Meditation, I2C errors).".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "lines": {
                        "type": "integer",
                        "description": "Number of recent lines to read (1..=100, default 50)."
                    }
                },
                "required": []
            }),
        },
        ToolDefinition {
            name: "get_compile_diagnostics".to_string(),
            description: "Preferred structured compiler diagnostics path. Returns parsed errors, warnings, failing source context lines, and used libraries without raw compiler noise.".to_string(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "raw_logs": {
                        "type": "string",
                        "description": "Optional raw compiler output to parse. If omitted, returns the cached diagnostics from the most recent compile."
                    },
                    "max_diagnostics": {
                        "type": "integer",
                        "description": "Maximum diagnostics to return (1..=30, default 10)."
                    }
                },
                "required": []
            }),
        },
    ]
}

/// Formats tool definitions for OpenAI-compatible APIs (Groq, Gemini, OpenAI, NVIDIA NIM, Ollama).
pub fn openai_tools_schema() -> Vec<serde_json::Value> {
    openai_tools_schema_for(None)
}

/// Formats filtered tool definitions for OpenAI-compatible APIs when an explicit subset is provided.
pub fn openai_tools_schema_for(allowed: Option<&[String]>) -> Vec<serde_json::Value> {
    filtered_definitions(allowed)
        .into_iter()
        .map(|tool| {
            serde_json::json!({
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.parameters,
                }
            })
        })
        .collect()
}

/// Formats tool definitions for Anthropic Claude Messages API.
pub fn anthropic_tools_schema() -> Vec<serde_json::Value> {
    anthropic_tools_schema_for(None)
}

/// Formats filtered tool definitions for Anthropic Claude Messages API when an explicit subset is provided.
pub fn anthropic_tools_schema_for(allowed: Option<&[String]>) -> Vec<serde_json::Value> {
    filtered_definitions(allowed)
        .into_iter()
        .map(|tool| {
            serde_json::json!({
                "name": tool.name,
                "description": tool.description,
                "input_schema": tool.parameters,
            })
        })
        .collect()
}

fn filtered_definitions(allowed: Option<&[String]>) -> Vec<ToolDefinition> {
    let defs = agent_tool_definitions();
    let Some(allowed_list) = allowed else {
        return defs;
    };
    defs.into_iter()
        .filter(|tool| allowed_list.iter().any(|name| name == &tool.name))
        .collect()
}

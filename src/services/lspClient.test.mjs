import test from "node:test";
import assert from "node:assert/strict";
import {
  pathToFileUri,
  fileUriToPath,
  buildJsonRpcRequest,
  buildJsonRpcNotification,
  lspDiagnosticToMarker,
  lspCompletionItemToMonaco,
  lspHoverToMonaco,
} from "./lspProtocol.ts";

test("pathToFileUri and fileUriToPath round-trip Unix and Windows paths", () => {
  const unixUri = pathToFileUri("/home/user/Arduino/Blink/Blink.ino");
  assert.equal(unixUri, "file:///home/user/Arduino/Blink/Blink.ino");
  assert.equal(fileUriToPath(unixUri), "/home/user/Arduino/Blink/Blink.ino");

  const winUri = pathToFileUri("C:\\Users\\Dev\\Blink\\Blink.ino");
  assert.equal(winUri, "file:///C:/Users/Dev/Blink/Blink.ino");
  assert.equal(fileUriToPath(winUri), "C:/Users/Dev/Blink/Blink.ino");

  const verbatimUri = pathToFileUri("\\\\?\\C:\\Users\\O'Brien\\C#\\Blink?.ino");
  assert.equal(verbatimUri, "file:///C:/Users/O'Brien/C%23/Blink%3F.ino");
});

test("JSON-RPC request and notification builders produce valid LSP payloads", () => {
  const req = JSON.parse(buildJsonRpcRequest(7, "textDocument/hover", { position: { line: 3 } }));
  assert.equal(req.jsonrpc, "2.0");
  assert.equal(req.id, 7);
  assert.equal(req.method, "textDocument/hover");

  const notif = JSON.parse(buildJsonRpcNotification("initialized", {}));
  assert.equal(notif.jsonrpc, "2.0");
  assert.equal("id" in notif, false);
  assert.equal(notif.method, "initialized");
});

test("lspDiagnosticToMarker converts 0-based LSP range to 1-based Monaco marker", () => {
  const marker = lspDiagnosticToMarker({
    range: {
      start: { line: 4, character: 2 },
      end: { line: 4, character: 10 },
    },
    severity: 1,
    source: "clangd",
    message: "use of undeclared identifier 'PORTZ'",
  });

  assert.equal(marker.severity, 8);
  assert.equal(marker.startLineNumber, 5);
  assert.equal(marker.startColumn, 3);
  assert.equal(marker.endLineNumber, 5);
  assert.equal(marker.endColumn, 11);
  assert.equal(marker.source, "clangd");
});

test("lspCompletionItemToMonaco and lspHoverToMonaco map clangd responses", () => {
  const defaultRange = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 5 };
  const item = lspCompletionItemToMonaco(
    {
      label: "digitalWrite",
      kind: 3,
      detail: "void digitalWrite(uint8_t pin, uint8_t val)",
      documentation: { kind: "markdown", value: "Write a HIGH or LOW value to a digital pin." },
    },
    defaultRange
  );
  assert.equal(item.label, "digitalWrite");
  assert.equal(item.kind, 1);
  assert.equal(item.insertText, "digitalWrite");

  const hover = lspHoverToMonaco({
    contents: { language: "cpp", value: "void digitalWrite(uint8_t pin, uint8_t val)" },
  });
  assert.ok(hover);
  assert.ok(hover.contents[0].value.includes("```cpp"));
});

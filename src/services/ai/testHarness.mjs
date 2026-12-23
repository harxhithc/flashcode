import { setIpcAdapterForTests } from "../ipc.ts";

export function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
  };
}

export function writeConfig(storage, config) {
  storage.setItem("flashcode_ai_config_v1", JSON.stringify(config));
}

export function installTauriHarness(handlerOrOpts) {
  const opts = typeof handlerOrOpts === "function"
    ? { chatHandler: handlerOrOpts }
    : handlerOrOpts;
  const originalWindow = globalThis.window;
  globalThis.window = { __TAURI_INTERNALS__: {} };
  setIpcAdapterForTests({
    invoke: async (command, args) => {
      if (command === "get_api_key") return `key-${args.provider}`;
      if (command === "set_api_key") return null;
      if (command === "delete_api_key") return null;
      if (command === "list_configured_providers") return [];
      if (command === "ai_test_connection") {
        if (opts.healthHandler) return opts.healthHandler(args.req);
        return { success: true, latencyMs: 12, message: "OK" };
      }
      if (command === "ai_chat_request") return opts.chatHandler(args.req);
      throw new Error(`Unexpected command: ${command}`);
    },
    listen: async () => () => {},
  });
  return () => {
    setIpcAdapterForTests(null);
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  };
}

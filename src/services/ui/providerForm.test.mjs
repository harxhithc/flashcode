import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOptionsFromFormState,
  buildSaveProviderArgs,
  buildTestConnectionArgs,
  defaultOpenRouterFormOptions,
  defaultProviderConnectionForm,
  formatActiveModelDisplayName,
  hasCustomProviderOptions,
  isOpenRouterEndpoint,
  normalizeModelId,
  optionsToFormState,
  parseCommaList,
  resolvePresetFormState,
  resolveSavedKeysList,
} from "./providerForm.ts";

test("resolvePresetFormState maps saved providers and preset defaults cleanly", () => {
  const preset = {
    defaultModel: "openai/gpt-oss-120b",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
  };

  const fromPreset = resolvePresetFormState(preset, undefined);
  assert.ok(fromPreset);
  assert.equal(fromPreset.connection.baseUrl, preset.defaultBaseUrl);
  assert.equal(fromPreset.connection.selectedModel, preset.defaultModel);
  assert.equal(fromPreset.connection.enabled, true);
  assert.equal(fromPreset.openRouter.allowFallbacks, true);

  const fromExisting = resolvePresetFormState(preset, {
    selectedModel: "models/gemini-2.5-flash",
    baseUrl: "",
    enabled: false,
    options: {
      temperature: 0.2,
      maxTokens: 2048,
      providerSort: "latency",
      allowFallbacks: false,
      dataCollection: "deny",
      zdr: true,
      providerOrder: ["anthropic", "google-vertex"],
      providerIgnore: ["azure"],
      fallbackModels: ["openai/gpt-4o-mini"],
      siteUrl: "https://example.com",
      appName: "FlashCode",
    },
  });
  assert.ok(fromExisting);
  assert.equal(fromExisting.connection.selectedModel, "gemini-2.5-flash");
  assert.equal(fromExisting.connection.baseUrl, preset.defaultBaseUrl);
  assert.equal(fromExisting.connection.enabled, false);
  assert.equal(fromExisting.connection.temperature, "0.2");
  assert.equal(fromExisting.connection.maxTokens, "2048");
  assert.equal(fromExisting.openRouter.sort, "latency");
  assert.equal(fromExisting.openRouter.allowFallbacks, false);
  assert.equal(fromExisting.openRouter.dataCollection, "deny");
  assert.equal(fromExisting.openRouter.zdr, true);
  assert.equal(fromExisting.openRouter.order, "anthropic, google-vertex");
  assert.equal(fromExisting.openRouter.ignore, "azure");
  assert.equal(fromExisting.openRouter.fallbackModels, "openai/gpt-4o-mini");
  assert.equal(fromExisting.openRouter.siteUrl, "https://example.com");
  assert.equal(fromExisting.openRouter.appName, "FlashCode");

  assert.equal(resolvePresetFormState(undefined, undefined), null);
});

test("buildOptionsFromFormState normalizes empty strings and rejects invalid numbers", () => {
  const emptyConn = defaultProviderConnectionForm();
  const emptyOr = defaultOpenRouterFormOptions();
  assert.equal(buildOptionsFromFormState(emptyConn, emptyOr), null);
  assert.equal(hasCustomProviderOptions(emptyConn, emptyOr), false);

  const built = buildOptionsFromFormState(
    { temperature: "0.4", maxTokens: "4096" },
    {
      sort: "price",
      allowFallbacks: false,
      dataCollection: "deny",
      zdr: true,
      order: " fireworks, , anthropic ",
      ignore: "  ",
      fallbackModels: "a/b, c/d",
      siteUrl: " https://flashcodeide.com ",
      appName: " FlashCode ",
    }
  );
  assert.deepEqual(built, {
    temperature: 0.4,
    maxTokens: 4096,
    providerSort: "price",
    allowFallbacks: false,
    dataCollection: "deny",
    zdr: true,
    providerOrder: ["fireworks", "anthropic"],
    fallbackModels: ["a/b", "c/d"],
    siteUrl: "https://flashcodeide.com",
    appName: "FlashCode",
  });

  const invalidNumbers = buildOptionsFromFormState(
    { temperature: "abc", maxTokens: "-10" },
    emptyOr
  );
  assert.equal(invalidNumbers, null);
  assert.equal(
    hasCustomProviderOptions({ ...emptyConn, temperature: "0.1" }, emptyOr),
    true
  );
  assert.equal(
    hasCustomProviderOptions({ ...emptyConn, enabled: false }, emptyOr),
    true
  );
  assert.equal(
    hasCustomProviderOptions(emptyConn, { ...emptyOr, zdr: true }),
    true
  );
});

test("test and save payload builders omit optional empty fields and respect supportsModelSelection", () => {
  const testArgs = buildTestConnectionArgs({
    providerId: "lmstudio",
    supportsModelSelection: false,
    connection: {
      apiKey: "  ",
      baseUrl: " http://localhost:1234/v1 ",
      selectedModel: "local-model",
    },
  });
  assert.deepEqual(testArgs, {
    providerId: "lmstudio",
    apiKey: "",
    baseUrl: "http://localhost:1234/v1",
  });

  const saveArgs = buildSaveProviderArgs({
    providerId: "openrouter",
    supportsModelSelection: true,
    connection: {
      apiKey: " sk-test ",
      baseUrl: "",
      selectedModel: " anthropic/claude-sonnet-4 ",
      enabled: true,
      temperature: "0.3",
      maxTokens: "",
    },
    openRouter: defaultOpenRouterFormOptions(),
  });
  assert.deepEqual(saveArgs, {
    providerId: "openrouter",
    apiKey: "sk-test",
    selectedModel: "anthropic/claude-sonnet-4",
    enabled: true,
    options: { temperature: 0.3 },
    makeActive: true,
  });
});

test("formatActiveModelDisplayName, optionsToFormState, and helper utilities behave consistently", () => {
  assert.equal(normalizeModelId("models/gemini-2.5-flash"), "gemini-2.5-flash");
  assert.deepEqual(parseCommaList("a, , b"), ["a", "b"]);
  assert.equal(parseCommaList(" , "), undefined);
  assert.equal(isOpenRouterEndpoint("openrouter", ""), true);
  assert.equal(isOpenRouterEndpoint("custom", "https://openrouter.ai/api/v1"), true);
  assert.equal(isOpenRouterEndpoint("groq", "https://api.groq.com/openai/v1"), false);
  assert.deepEqual(resolveSavedKeysList({ maskedKeys: ["k1", "k2"] }), ["k1", "k2"]);
  assert.deepEqual(resolveSavedKeysList({ maskedKey: "k1" }), ["k1"]);
  assert.deepEqual(resolveSavedKeysList(null), []);

  assert.equal(formatActiveModelDisplayName(null, null), "Setup AI Provider");
  assert.equal(
    formatActiveModelDisplayName({ id: "lmstudio", name: "LM Studio" }, "org/qwen3.5-4b", false),
    "LM Studio • qwen3.5-4b"
  );
  assert.equal(
    formatActiveModelDisplayName({ id: "lmstudio", name: "LM Studio" }, null, false),
    "LM Studio"
  );
  assert.equal(
    formatActiveModelDisplayName(
      { id: "groq", name: "Groq", selectedModel: "openai/gpt-oss-20b" },
      null
    ),
    "Groq • GPT-OSS 20B"
  );
  assert.equal(
    formatActiveModelDisplayName(
      { id: "custom", name: "Local", selectedModel: "org/my-coder-7b" },
      null
    ),
    "Local • my-coder-7b"
  );

  const reset = optionsToFormState(undefined, true);
  assert.equal(reset.connectionPatch.temperature, "");
  assert.equal(reset.openRouter.sort, "default");
});

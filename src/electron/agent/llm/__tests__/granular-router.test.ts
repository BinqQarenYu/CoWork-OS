import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_GRANULAR_ROUTING_CONFIG,
  GranularCircuitBreaker,
  classifyTaskGranularity,
  estimateRequestInputTokens,
  normalizeGranularRoutingConfig,
  resolveGranularRoutePlan,
  trimRequestForMicroGranular,
} from "../granular-router";
import { OllamaProvider } from "../ollama-provider";
import { LLMProviderFactory } from "../provider-factory";
import { TaskExecutor } from "../../executor";

describe("Granular Task Classifier & 4-Tier Router", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("classifies < 2000 token single-step calls as MICRO_GRANULAR and trims workspace history", () => {
    const cfg = normalizeGranularRoutingConfig({ enabled: true });
    const req = {
      system: "S".repeat(3000),
      messages: [
        { role: "user" as const, content: "Old turn 1 workspace dump" },
        { role: "assistant" as const, content: "Old reply 1" },
        { role: "user" as const, content: "Old turn 2" },
        { role: "assistant" as const, content: "Old reply 2" },
        { role: "user" as const, content: "Parse git status output and format JSON" },
      ],
    };

    const classification = classifyTaskGranularity(req, "git status check", cfg);
    expect(classification.estimatedTokens).toBeLessThan(2000);
    expect(classification.tier).toBe("MICRO_GRANULAR");

    const plan = resolveGranularRoutePlan(
      {
        ollama: { baseUrl: "http://localhost:11434" },
        gemini: { apiKey: "gem-test-key" },
        deepseek: { apiKey: "ds-test-key" },
        granularRouting: { enabled: true, deepseekEscalationEnabled: true },
      },
      req,
      "git status check",
    );

    expect(plan.tier).toBe("MICRO_GRANULAR");
    expect(plan.candidates.map((c) => c.slot)).toEqual([
      "ollama-cloud",
      "gemini",
      "deepseek",
      "ollama-local",
    ]);
    expect(plan.candidates[0]).toMatchObject({
      slot: "ollama-cloud",
      providerType: "ollama",
      modelId: "gemma4:cloud",
      trimContext: true,
    });

    const trimmed = trimRequestForMicroGranular(req);
    expect(trimmed.messages).toHaveLength(1);
    expect(trimmed.messages[0].content).toBe("Parse git status output and format JSON");
    expect((trimmed.system || "").length).toBeLessThanOrEqual(1600);
  });

  it("classifies STANDARD_CONTEXT (2k-32k) and HEAVY_ARCHITECTURAL (>32k) to Gemini first", () => {
    const mediumReq = {
      system: "System instructions",
      messages: [{ role: "user" as const, content: "A".repeat(12000) }],
    };
    const heavyReq = {
      system: "System instructions",
      messages: [{ role: "user" as const, content: "B".repeat(140000) }],
    };

    const stdPlan = resolveGranularRoutePlan(
      {
        ollama: { baseUrl: "http://localhost:11434" },
        gemini: { apiKey: "gem-key" },
        granularRouting: { enabled: true },
      },
      mediumReq,
      "multi-file edit",
    );
    expect(stdPlan.tier).toBe("STANDARD_CONTEXT");
    expect(stdPlan.candidates[0]).toMatchObject({
      slot: "gemini",
      modelId: "gemini-2.5-flash",
    });

    const heavyPlan = resolveGranularRoutePlan(
      {
        ollama: { baseUrl: "http://localhost:11434" },
        gemini: { apiKey: "gem-key" },
        deepseek: { apiKey: "ds-key" },
        granularRouting: { enabled: true, deepseekEscalationEnabled: true },
      },
      heavyReq,
      "full-repo refactoring",
    );
    expect(heavyPlan.tier).toBe("HEAVY_ARCHITECTURAL");
    expect(heavyPlan.candidates[0]).toMatchObject({
      slot: "gemini",
      modelId: "gemini-2.5-pro",
    });
    expect(heavyPlan.candidates.find((c) => c.slot === "deepseek")?.modelId).toBe("deepseek-v4-pro");
  });

  it("skips Route C (DeepSeek) cleanly when disabled, even with missing DeepSeek key", () => {
    const mediumReq = {
      system: "System",
      messages: [{ role: "user" as const, content: "X".repeat(10000) }],
    };
    const plan = resolveGranularRoutePlan(
      {
        ollama: { baseUrl: "http://localhost:11434" },
        gemini: { apiKey: "gem-key" },
        granularRouting: { enabled: true, deepseekEscalationEnabled: false },
      },
      mediumReq,
      "standard edit",
    );

    expect(plan.candidates.map((c) => c.slot)).toEqual([
      "gemini",
      "ollama-cloud",
      "ollama-local",
    ]);
    expect(plan.candidates.some((c) => c.slot === "deepseek")).toBe(false);
    expect(plan.candidates[2].providerConfigOverrides?.ollamaNumCtxCap).toBe(16384);
  });

  it("puts Gemini into non-blocking cooldown on 429/503 and restores it after expiry", () => {
    const breaker = new GranularCircuitBreaker();
    const start = 1_000_000;

    const err429 = Object.assign(new Error("429 RESOURCE_EXHAUSTED"), { status: 429 });
    expect(breaker.recordGeminiFailure(err429, 60, start)).toBe(true);
    expect(breaker.isGeminiInCooldown(start + 10_000)).toBe(true);

    const req = {
      system: "Sys",
      messages: [{ role: "user" as const, content: "Y".repeat(10000) }],
    };
    const duringCooldown = resolveGranularRoutePlan(
      {
        ollama: { baseUrl: "http://localhost:11434" },
        gemini: { apiKey: "gem-key" },
        deepseek: { apiKey: "ds-key" },
        granularRouting: { enabled: true, deepseekEscalationEnabled: true },
      },
      req,
      "standard edit",
      { now: start + 10_000, circuitBreaker: breaker },
    );
    expect(duringCooldown.geminiInCooldown).toBe(true);
    expect(duringCooldown.candidates.map((c) => c.slot)).toEqual([
      "ollama-cloud",
      "deepseek",
      "ollama-local",
    ]);

    // After 60s expires, Gemini is automatically restored
    expect(breaker.isGeminiInCooldown(start + 61_000)).toBe(false);
    const afterCooldown = resolveGranularRoutePlan(
      {
        ollama: { baseUrl: "http://localhost:11434" },
        gemini: { apiKey: "gem-key" },
        granularRouting: { enabled: true },
      },
      req,
      "standard edit",
      { now: start + 61_000, circuitBreaker: breaker },
    );
    expect(afterCooldown.geminiInCooldown).toBe(false);
    expect(afterCooldown.candidates[0].slot).toBe("gemini");
  });

  it("fails over live inside TaskExecutor on Gemini 429 through DeepSeek to Local Ollama", async () => {
    const executor = Object.create(TaskExecutor.prototype) as Any;
    const breaker = new GranularCircuitBreaker();
    executor.granularCircuitBreaker = breaker;
    executor.task = { id: "t-1", title: "Test", prompt: "Work", status: "running", source: "ui" };
    executor.daemon = {};
    executor.abortController = new AbortController();
    executor.logTag = "[TestExec]";
    executor.provider = { type: "gemini", createMessage: vi.fn() };
    executor.modelId = "gemini-2.5-flash";
    executor.modelKey = "gemini-2.5-flash";
    executor.resolvedModelKey = "gemini-2.5-flash";
    executor.llmProfileUsed = "cheap";
    executor.providerFailoverIndex = 0;
    executor.providerFailoverSelections = [];
    executor.providerFailoverPreserveUntil = 0;
    executor.emitEvent = vi.fn();
    executor.refreshProviderIfSettingsChanged = vi.fn();
    executor.modelSelectionConfig = vi.fn().mockReturnValue({});
    executor.isVerificationTaskRoute = vi.fn().mockReturnValue(false);
    executor.hasExplicitTaskRouteOverride = vi.fn().mockReturnValue(false);
    executor.recordLlmTurnWithoutUsage = vi.fn();

    const settings = {
      providerType: "gemini" as const,
      modelKey: "gemini-2.5-flash",
      ollama: { baseUrl: "http://localhost:11434", model: "qwen2.5-coder:7b" },
      gemini: { apiKey: "gem-key", model: "gemini-2.5-flash" },
      deepseek: { apiKey: "ds-key", model: "deepseek-flash" },
      granularRouting: {
        ...DEFAULT_GRANULAR_ROUTING_CONFIG,
        enabled: true,
        geminiMinIntervalMs: 0,
        geminiCooldownSeconds: 60,
        deepseekEscalationEnabled: true,
      },
    };
    executor.cachedLlmSettings = settings;
    vi.spyOn(LLMProviderFactory, "loadSettings").mockReturnValue(settings as Any);

    const attempts: Array<{ type: string; model: string; numCtxCap?: number }> = [];
    vi.spyOn(LLMProviderFactory, "createProvider").mockImplementation((cfg: Any) => {
      attempts.push({ type: cfg.type, model: cfg.model, numCtxCap: cfg.ollamaNumCtxCap });
      return {
        type: cfg.type,
        createMessage: vi.fn(async () => {
          if (cfg.type === "gemini") {
            throw Object.assign(new Error("429 RESOURCE_EXHAUSTED"), { status: 429 });
          }
          if (cfg.model === "gemma4:cloud") {
            throw Object.assign(new Error("503 Service Unavailable"), { status: 503 });
          }
          if (cfg.type === "deepseek") {
            throw Object.assign(new Error("503 DeepSeek busy"), { status: 503 });
          }
          return {
            content: [{ type: "text", text: "Recovered via local ollama" }],
            stopReason: "end_turn",
            usage: { inputTokens: 10, outputTokens: 5 },
          };
        }),
      } as Any;
    });

    executor.provider.createMessage = vi.fn(async () => {
      attempts.push({ type: "gemini", model: "gemini-2.5-flash" });
      throw Object.assign(new Error("429 RESOURCE_EXHAUSTED"), { status: 429 });
    });

    const response = await executor.createMessageWithTimeout(
      {
        model: "gemini-2.5-flash",
        maxTokens: 1024,
        system: "System",
        messages: [{ role: "user", content: "Z".repeat(12000) }],
      },
      10_000,
      "standard code edit",
    );

    expect(response.content[0].text).toBe("Recovered via local ollama");
    expect(breaker.isGeminiInCooldown()).toBe(true);
    expect(attempts.map((a) => `${a.type}:${a.model}`)).toEqual([
      "gemini:gemini-2.5-flash",
      "ollama:gemma4:cloud",
      "deepseek:deepseek-flash",
      "ollama:qwen2.5-coder:7b",
    ]);
    expect(attempts[3].numCtxCap).toBe(16384);
  });

  it("caps local Ollama num_ctx at 16384 while leaving :cloud tags uncapped by local VRAM cap", async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/show")) {
        return {
          ok: true,
          json: async () => ({ model_info: { "llama.context_length": 131072 } }),
        } as unknown as Response;
      }
      seenBodies.push(JSON.parse(String(init?.body)));
      return {
        ok: true,
        json: async () => ({
          model: "test",
          created_at: new Date().toISOString(),
          message: { role: "assistant", content: "ok" },
          done: true,
          done_reason: "stop",
        }),
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const localProvider = new OllamaProvider({
      type: "ollama",
      model: "qwen2.5-coder:7b",
      ollamaBaseUrl: "http://localhost:11434",
      ollamaNumCtxCap: 16384,
    });
    await localProvider.createMessage({
      model: "qwen2.5-coder:7b",
      maxTokens: 512,
      system: "Hi",
      messages: [{ role: "user", content: "Ping" }],
    });
    expect((seenBodies[0].options as Record<string, unknown>).num_ctx).toBe(16384);

    const cloudProvider = new OllamaProvider({
      type: "ollama",
      model: "gemma4:cloud",
      ollamaBaseUrl: "http://localhost:11434",
      ollamaNumCtxCap: 16384,
    });
    await cloudProvider.createMessage({
      model: "gemma4:cloud",
      maxTokens: 512,
      system: "Hi",
      messages: [{ role: "user", content: "Ping" }],
    });
    expect((seenBodies[1].options as Record<string, unknown>).num_ctx).toBe(32768);
  });

  it("estimates request tokens across system, messages, and tool schemas", () => {
    const tokens = estimateRequestInputTokens({
      system: "A".repeat(400),
      messages: [{ role: "user", content: "B".repeat(400) }],
      tools: [{ name: "list_files", description: "List", input_schema: { type: "object" } }],
    });
    expect(tokens).toBeGreaterThan(200);
    expect(tokens).toBeLessThan(400);
  });
});

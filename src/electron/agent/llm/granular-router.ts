import type {
  GranularRouteSlot,
  GranularRoutingConfig,
  TaskGranularityTier,
} from "../../../shared/types";
import type { LLMMessage, LLMProviderConfig, LLMRequest } from "./types";
import { classifyProviderError } from "./provider-error-classifier";
import {
  getQuickHostResourceState,
  resolveSafeLocalOllamaNumCtx,
} from "../../utils/host-resource-monitor";

export interface NormalizedGranularRoutingConfig {
  enabled: boolean;
  granularOffloadTokenThreshold: number;
  heavyContextTokenThreshold: number;
  ollamaCloudModel: string;
  geminiStandardModel: string;
  geminiHeavyModel: string;
  geminiMinIntervalMs: number;
  geminiCooldownSeconds: number;
  deepseekEscalationEnabled: boolean;
  deepseekRoutineModel: string;
  deepseekHeavyModel: string;
  ollamaLocalModel: string;
  ollamaLocalNumCtxCap: number;
}

export const DEFAULT_GRANULAR_ROUTING_CONFIG: NormalizedGranularRoutingConfig = {
  enabled: false,
  granularOffloadTokenThreshold: 2000,
  heavyContextTokenThreshold: 32000,
  ollamaCloudModel: "gemma4:cloud",
  geminiStandardModel: "gemini-2.5-flash",
  geminiHeavyModel: "gemini-2.5-pro",
  geminiMinIntervalMs: 1200,
  geminiCooldownSeconds: 60,
  deepseekEscalationEnabled: false,
  deepseekRoutineModel: "deepseek-flash",
  deepseekHeavyModel: "deepseek-v4-pro",
  ollamaLocalModel: "llama3.2:latest",
  ollamaLocalNumCtxCap: 4096,
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function cleanString(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

export function normalizeGranularRoutingConfig(
  raw?: GranularRoutingConfig,
): NormalizedGranularRoutingConfig {
  return {
    enabled: raw?.enabled === true,
    granularOffloadTokenThreshold: clampInt(
      raw?.granularOffloadTokenThreshold,
      DEFAULT_GRANULAR_ROUTING_CONFIG.granularOffloadTokenThreshold,
      200,
      32000,
    ),
    heavyContextTokenThreshold: clampInt(
      raw?.heavyContextTokenThreshold,
      DEFAULT_GRANULAR_ROUTING_CONFIG.heavyContextTokenThreshold,
      4000,
      200000,
    ),
    ollamaCloudModel: cleanString(
      raw?.ollamaCloudModel,
      DEFAULT_GRANULAR_ROUTING_CONFIG.ollamaCloudModel,
    ),
    geminiStandardModel: cleanString(
      raw?.geminiStandardModel,
      DEFAULT_GRANULAR_ROUTING_CONFIG.geminiStandardModel,
    ),
    geminiHeavyModel: cleanString(
      raw?.geminiHeavyModel,
      DEFAULT_GRANULAR_ROUTING_CONFIG.geminiHeavyModel,
    ),
    geminiMinIntervalMs: clampInt(
      raw?.geminiMinIntervalMs,
      DEFAULT_GRANULAR_ROUTING_CONFIG.geminiMinIntervalMs,
      0,
      60000,
    ),
    geminiCooldownSeconds: clampInt(
      raw?.geminiCooldownSeconds,
      DEFAULT_GRANULAR_ROUTING_CONFIG.geminiCooldownSeconds,
      0,
      3600,
    ),
    deepseekEscalationEnabled: raw?.deepseekEscalationEnabled === true,
    deepseekRoutineModel: cleanString(
      raw?.deepseekRoutineModel,
      DEFAULT_GRANULAR_ROUTING_CONFIG.deepseekRoutineModel,
    ),
    deepseekHeavyModel: cleanString(
      raw?.deepseekHeavyModel,
      DEFAULT_GRANULAR_ROUTING_CONFIG.deepseekHeavyModel,
    ),
    ollamaLocalModel: cleanString(
      raw?.ollamaLocalModel,
      DEFAULT_GRANULAR_ROUTING_CONFIG.ollamaLocalModel,
    ),
    ollamaLocalNumCtxCap: clampInt(
      raw?.ollamaLocalNumCtxCap,
      DEFAULT_GRANULAR_ROUTING_CONFIG.ollamaLocalNumCtxCap,
      2048,
      131072,
    ),
  };
}

function estimateMessageChars(message: LLMMessage): number {
  if (typeof message.content === "string") {
    return message.content.length;
  }
  if (!Array.isArray(message.content)) return 0;
  let total = 0;
  for (const part of message.content) {
    if (part.type === "text") {
      total += part.text.length;
    } else if (part.type === "tool_use") {
      total += part.name.length + JSON.stringify(part.input || {}).length;
    } else if (part.type === "tool_result") {
      total += String(part.content || "").length;
    } else if (part.type === "image") {
      total += 1024;
    }
  }
  return total;
}

/** Deterministic token estimate (~4 characters per token) for pre-dispatch classification. */
export function estimateRequestInputTokens(request: {
  system?: string;
  messages?: LLMMessage[];
  tools?: unknown[];
}): number {
  let chars = typeof request.system === "string" ? request.system.length : 0;
  for (const msg of request.messages || []) {
    chars += estimateMessageChars(msg);
  }
  if (Array.isArray(request.tools) && request.tools.length > 0) {
    chars += JSON.stringify(request.tools).length;
  }
  return Math.ceil(chars / 4);
}

const MICRO_OPERATION_PATTERN =
  /\b(list|rename|git[ _-]?(?:status|diff)|regex|json|csv|format|log|snippet|boilerplate|dream|compact|compaction|memory|title|summary|classify)\b/i;

const HEAVY_OPERATION_PATTERN =
  /\b(architect|refactor|full[ _-]?repo|debug|algorithm|verification|critique|deep[ _-]?reason|multi[ _-]?file[ _-]?refactor)\b/i;

export function classifyTaskGranularity(
  request: { system?: string; messages?: LLMMessage[]; tools?: unknown[] },
  operation: string,
  config: NormalizedGranularRoutingConfig,
  options?: { isVerification?: boolean },
): { tier: TaskGranularityTier; estimatedTokens: number } {
  const estimatedTokens = estimateRequestInputTokens(request);
  const lastUserMsg = [...(request.messages || [])]
    .reverse()
    .find((m) => m.role === "user");
  const lastUserText =
    typeof lastUserMsg?.content === "string"
      ? lastUserMsg.content
      : Array.isArray(lastUserMsg?.content)
        ? lastUserMsg.content
            .filter((b): b is { type: "text"; text: string } => b.type === "text")
            .map((b) => b.text)
            .join(" ")
        : "";
  const combinedHint = `${operation} ${lastUserText.slice(0, 500)}`;

  if (estimatedTokens > config.heavyContextTokenThreshold) {
    return { tier: "HEAVY_ARCHITECTURAL", estimatedTokens };
  }

  if (
    (options?.isVerification || HEAVY_OPERATION_PATTERN.test(combinedHint)) &&
    estimatedTokens >= config.granularOffloadTokenThreshold
  ) {
    return { tier: "HEAVY_ARCHITECTURAL", estimatedTokens };
  }

  if (
    estimatedTokens < config.granularOffloadTokenThreshold &&
    (!HEAVY_OPERATION_PATTERN.test(combinedHint) || MICRO_OPERATION_PATTERN.test(combinedHint))
  ) {
    return { tier: "MICRO_GRANULAR", estimatedTokens };
  }

  return { tier: "STANDARD_CONTEXT", estimatedTokens };
}

const MAX_MICRO_SYSTEM_CHARS = 1600;

/**
 * Strip unnecessary workspace history on MICRO_GRANULAR calls so only the
 * target snippet / recent turn slice is sent to Route A (ollama-cloud).
 */
export function trimRequestForMicroGranular<T extends Omit<LLMRequest, "signal">>(request: T): T {
  const messages = Array.isArray(request.messages) ? request.messages : [];
  const lastMessage = messages[messages.length - 1];
  const keepCount =
    lastMessage &&
    Array.isArray(lastMessage.content) &&
    lastMessage.content.some((block) => block.type === "tool_result")
      ? 2
      : 1;
  const trimmedMessages = messages.length > keepCount ? messages.slice(-keepCount) : [...messages];

  const system =
    typeof request.system === "string" && request.system.length > MAX_MICRO_SYSTEM_CHARS
      ? request.system.slice(0, MAX_MICRO_SYSTEM_CHARS)
      : request.system;

  return {
    ...request,
    system,
    messages: trimmedMessages,
  };
}

export interface GranularRouteCandidate {
  slot: GranularRouteSlot;
  providerType: "ollama" | "gemini" | "deepseek";
  modelId: string;
  trimContext: boolean;
  providerConfigOverrides?: Partial<LLMProviderConfig>;
}

export interface GranularSettingsSnapshot {
  ollama?: { baseUrl?: string; model?: string; apiKey?: string };
  gemini?: { apiKey?: string; model?: string };
  deepseek?: { apiKey?: string; model?: string; baseUrl?: string };
  granularRouting?: GranularRoutingConfig;
}

export interface GranularRoutePlan {
  tier: TaskGranularityTier;
  estimatedTokens: number;
  geminiInCooldown: boolean;
  candidates: GranularRouteCandidate[];
}

/** Non-blocking circuit breaker and RPM pacing state for Route B (Gemini Free Tier). */
export class GranularCircuitBreaker {
  private geminiCooldownUntil = 0;
  private lastGeminiRequestAt = 0;

  isGeminiInCooldown(now = Date.now()): boolean {
    if (this.geminiCooldownUntil <= 0) return false;
    if (now >= this.geminiCooldownUntil) {
      this.geminiCooldownUntil = 0;
      return false;
    }
    return true;
  }

  getGeminiCooldownUntil(now = Date.now()): number | undefined {
    return this.isGeminiInCooldown(now) ? this.geminiCooldownUntil : undefined;
  }

  recordGeminiFailure(error: unknown, cooldownSeconds: number, now = Date.now()): boolean {
    const classification = classifyProviderError(error);
    const msg = String((error as { message?: unknown })?.message || "").toLowerCase();
    const status = (error as { status?: unknown })?.status;
    const isRateOrOutage =
      status === 429 ||
      status === 503 ||
      classification.status === 429 ||
      classification.status === 503 ||
      classification.reason === "rate_limited" ||
      classification.reason === "quota_exhausted" ||
      classification.reason === "overloaded" ||
      msg.includes("resource_exhausted") ||
      msg.includes("429") ||
      msg.includes("503");

    if (!isRateOrOutage) {
      return false;
    }

    const boundedSeconds = clampInt(cooldownSeconds, 60, 0, 3600);
    const retryAfterMs =
      typeof classification.retryAfterMs === "number" && classification.retryAfterMs > 0
        ? classification.retryAfterMs
        : 0;
    const cooldownMs = Math.max(boundedSeconds * 1000, retryAfterMs);
    this.geminiCooldownUntil = now + cooldownMs;
    return true;
  }

  reset(): void {
    this.geminiCooldownUntil = 0;
    this.lastGeminiRequestAt = 0;
  }

  async waitForGeminiPacing(
    minIntervalMs: number,
    signal?: AbortSignal,
    sleepImpl: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ): Promise<void> {
    if (minIntervalMs <= 0) {
      this.lastGeminiRequestAt = Date.now();
      return;
    }
    const now = Date.now();
    const elapsed = now - this.lastGeminiRequestAt;
    if (this.lastGeminiRequestAt > 0 && elapsed < minIntervalMs) {
      if (signal?.aborted) {
        throw new Error("Request cancelled");
      }
      await sleepImpl(minIntervalMs - elapsed);
    }
    this.lastGeminiRequestAt = Date.now();
  }
}

export const sharedGranularCircuitBreaker = new GranularCircuitBreaker();

export function resolveGranularRoutePlan(
  settings: GranularSettingsSnapshot,
  request: { system?: string; messages?: LLMMessage[]; tools?: unknown[] },
  operation: string,
  options?: {
    isVerification?: boolean;
    now?: number;
    circuitBreaker?: GranularCircuitBreaker;
    hostRamPercent?: number;
  },
): GranularRoutePlan {
  const config = normalizeGranularRoutingConfig(settings.granularRouting);
  const now = options?.now ?? Date.now();
  const breaker = options?.circuitBreaker ?? sharedGranularCircuitBreaker;
  const geminiInCooldown = breaker.isGeminiInCooldown(now);
  const hostRamPercent = options?.hostRamPercent ?? getQuickHostResourceState().ramPercent;
  const safeLocalNumCtxCap = resolveSafeLocalOllamaNumCtx(
    config.ollamaLocalNumCtxCap,
    hostRamPercent,
  );

  const { tier, estimatedTokens } = classifyTaskGranularity(request, operation, config, {
    isVerification: options?.isVerification,
  });

  const ollamaBaseUrl = settings.ollama?.baseUrl || "http://localhost:11434";
  const hasOllama = Boolean(ollamaBaseUrl);
  const hasGemini = Boolean(settings.gemini?.apiKey?.trim());
  const hasDeepSeek =
    config.deepseekEscalationEnabled === true && Boolean(settings.deepseek?.apiKey?.trim());

  const routeA: GranularRouteCandidate | null = hasOllama
    ? {
        slot: "ollama-cloud",
        providerType: "ollama",
        modelId: config.ollamaCloudModel,
        trimContext: tier === "MICRO_GRANULAR",
        providerConfigOverrides: {
          ollamaBaseUrl,
          ollamaApiKey: settings.ollama?.apiKey,
        },
      }
    : null;

  const routeB: GranularRouteCandidate | null =
    hasGemini && !geminiInCooldown
      ? {
          slot: "gemini",
          providerType: "gemini",
          modelId:
            tier === "HEAVY_ARCHITECTURAL" ? config.geminiHeavyModel : config.geminiStandardModel,
          trimContext: false,
        }
      : null;

  const routeC: GranularRouteCandidate | null = hasDeepSeek
    ? {
        slot: "deepseek",
        providerType: "deepseek",
        modelId:
          tier === "HEAVY_ARCHITECTURAL" ? config.deepseekHeavyModel : config.deepseekRoutineModel,
        trimContext: false,
      }
    : null;

  const routeD: GranularRouteCandidate | null = hasOllama
    ? {
        slot: "ollama-local",
        providerType: "ollama",
        modelId: config.ollamaLocalModel,
        trimContext: false,
        providerConfigOverrides: {
          ollamaBaseUrl,
          ollamaApiKey: settings.ollama?.apiKey,
          ollamaNumCtxCap: safeLocalNumCtxCap,
        },
      }
    : null;

  const ordered =
    tier === "MICRO_GRANULAR"
      ? [routeA, routeB, routeC, routeD]
      : [routeB, routeA, routeC, routeD];

  const candidates: GranularRouteCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of ordered) {
    if (!candidate) continue;
    const key = `${candidate.slot}:${candidate.providerType}:${candidate.modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);
  }

  return {
    tier,
    estimatedTokens,
    geminiInCooldown,
    candidates,
  };
}

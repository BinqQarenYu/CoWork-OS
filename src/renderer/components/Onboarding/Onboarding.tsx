import { useEffect, useState } from "react";
import { ArrowRight, CheckCircle2, ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import type { LLMProviderType } from "../../../shared/types";
import {
  buildOnboardingLLMTestConfig,
  getOnboardingDefaultModel,
} from "../../hooks/useOnboardingFlow";
import "./start-screen.css";

interface OnboardingProps {
  onComplete: (dontShowAgain: boolean, firstPrompt?: string) => void | Promise<void>;
  workspaceId?: string | null;
  initialPrompt?: string;
}

interface QuickProvider {
  id: LLMProviderType;
  name: string;
  hint: string;
  requiresKey: boolean;
  keyUrl?: string;
}

const PRIMARY_PROVIDERS: QuickProvider[] = [
  {
    id: "anthropic",
    name: "Claude",
    hint: "Great for writing, planning & code",
    requiresKey: true,
    keyUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "openai",
    name: "OpenAI",
    hint: "Fast all-purpose reasoning",
    requiresKey: true,
    keyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "gemini",
    name: "Gemini",
    hint: "Strong multimodal & research",
    requiresKey: true,
    keyUrl: "https://aistudio.google.com/app/apikey",
  },
  {
    id: "ollama",
    name: "Local Ollama",
    hint: "Private, runs on this computer",
    requiresKey: false,
  },
];

const EXTRA_PROVIDERS: QuickProvider[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    hint: "One key for many models",
    requiresKey: true,
    keyUrl: "https://openrouter.ai/keys",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    hint: "Low-cost reasoning",
    requiresKey: true,
    keyUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "groq",
    name: "Groq",
    hint: "Ultra-fast open models",
    requiresKey: true,
    keyUrl: "https://console.groq.com/keys",
  },
  {
    id: "xai",
    name: "Grok (xAI)",
    hint: "xAI models",
    requiresKey: true,
    keyUrl: "https://console.x.ai/",
  },
];

const STARTER_IDEAS = [
  {
    title: "Summarize a folder or doc",
    description: "Turn messy notes or files into a clean summary & action list.",
    prompt: "Help me organize and summarize the files in my current workspace.",
  },
  {
    title: "Research & write a brief",
    description: "Gather facts from the web and deliver a clear report.",
    prompt: "Research a topic with me and create a concise, well-structured brief.",
  },
  {
    title: "Create a 3D concept in Blender",
    description: "Draft and render an architectural concept with Blender.",
    prompt: "Help me design and render a clean architectural concept in Blender.",
  },
  {
    title: "Set up a daily routine",
    description: "Automate a recurring check-in or report in plain English.",
    prompt: "Help me set up a simple recurring daily routine.",
  },
];

/**
 * Streamlined 2-step Start Screen (< 30 seconds to first work):
 *   1. Auto-detect local Ollama or existing configured brain (or connect 1 key).
 *   2. Pick a starter idea or type anything to land straight in Chat.
 */
export function Onboarding({ onComplete, initialPrompt }: OnboardingProps) {
  const [step, setStep] = useState<"brain" | "start">("brain");
  const [checking, setChecking] = useState(true);
  const [readyLabel, setReadyLabel] = useState<string | null>(null);
  const [detectedOllamaModel, setDetectedOllamaModel] = useState<string | null>(null);
  const [selectedProvider, setSelectedProvider] = useState<LLMProviderType>("anthropic");
  const [showMoreProviders, setShowMoreProviders] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customPrompt, setCustomPrompt] = useState(initialPrompt ?? "");

  useEffect(() => {
    let active = true;
    const probe = async () => {
      try {
        const status = await window.electronAPI?.getLLMConfigStatus?.();
        if (!active) return;
        const activeConfigured = status?.providers?.find(
          (provider) => provider.type === status.currentProvider && provider.configured,
        );
        if (activeConfigured) {
          setReadyLabel(`${activeConfigured.name} (${status.currentModel})`);
          setSelectedProvider(activeConfigured.type);
          setStep("start");
          setChecking(false);
          return;
        }
      } catch {
        // Fall through to Ollama probe.
      }

      try {
        const models = await Promise.race([
          window.electronAPI?.getOllamaModels?.().catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
        ]);
        if (!active) return;
        if (Array.isArray(models) && models.length > 0) {
          const best = models[0]?.name || "llama3.2";
          setDetectedOllamaModel(best);
          setSelectedProvider("ollama");
          setReadyLabel(`Local Ollama detected (${best})`);
        }
      } catch {
        // No local Ollama detected; user can pick a provider.
      } finally {
        if (active) setChecking(false);
      }
    };
    void probe();
    return () => {
      active = false;
    };
  }, []);

  const allProviders = showMoreProviders
    ? [...PRIMARY_PROVIDERS, ...EXTRA_PROVIDERS]
    : PRIMARY_PROVIDERS;
  const activeProviderMeta =
    [...PRIMARY_PROVIDERS, ...EXTRA_PROVIDERS].find((item) => item.id === selectedProvider) ||
    PRIMARY_PROVIDERS[0];

  const handleConnectBrain = async () => {
    setError(null);
    setSaving(true);
    try {
      const existing = await window.electronAPI?.getLLMSettings?.().catch(() => null);
      const trimmedKey = apiKey.trim();

      if (activeProviderMeta.requiresKey && !trimmedKey) {
        setError(`Paste your ${activeProviderMeta.name} API key to connect.`);
        setSaving(false);
        return;
      }

      const ollamaUrl = existing?.ollama?.baseUrl || "http://localhost:11434";
      let modelKey =
        selectedProvider === "ollama" && detectedOllamaModel
          ? detectedOllamaModel
          : getOnboardingDefaultModel(selectedProvider);

      if (selectedProvider === "ollama" && !detectedOllamaModel) {
        const installed = await Promise.race([
          window.electronAPI?.getOllamaModels?.().catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
        ]);
        if (!Array.isArray(installed) || installed.length === 0) {
          setError(
            "Ollama isn't running or has no models yet. Start Ollama and run `ollama pull qwen3`, or pick a cloud provider.",
          );
          setSaving(false);
          return;
        }
        modelKey = installed[0].name;
        setDetectedOllamaModel(modelKey);
      }

      const testConfig = buildOnboardingLLMTestConfig(selectedProvider, trimmedKey, ollamaUrl);
      if (selectedProvider === "ollama") {
        testConfig.modelKey = modelKey;
      }

      if (window.electronAPI?.testLLMProvider) {
        const testResult = await window.electronAPI.testLLMProvider(testConfig);
        if (!testResult?.success) {
          setError(testResult?.error || "Could not connect. Check the key and try again.");
          setSaving(false);
          return;
        }
      }

      const nextSettings: Record<string, unknown> = {
        ...(existing || {}),
        providerType: selectedProvider,
        modelKey,
      };
      if (selectedProvider === "anthropic") {
        nextSettings.anthropic = { ...(existing?.anthropic || {}), apiKey: trimmedKey };
      } else if (selectedProvider === "openai") {
        nextSettings.openai = {
          ...(existing?.openai || {}),
          apiKey: trimmedKey,
          authMethod: "api_key",
        };
      } else if (selectedProvider === "gemini") {
        nextSettings.gemini = { ...(existing?.gemini || {}), apiKey: trimmedKey };
      } else if (selectedProvider === "openrouter") {
        nextSettings.openrouter = {
          ...(existing?.openrouter || {}),
          apiKey: trimmedKey,
          model: modelKey,
        };
      } else if (selectedProvider === "deepseek") {
        nextSettings.deepseek = {
          ...(existing?.deepseek || {}),
          apiKey: trimmedKey,
          model: modelKey,
        };
      } else if (selectedProvider === "groq") {
        nextSettings.groq = { ...(existing?.groq || {}), apiKey: trimmedKey };
      } else if (selectedProvider === "xai") {
        nextSettings.xai = { ...(existing?.xai || {}), apiKey: trimmedKey };
      } else if (selectedProvider === "ollama") {
        nextSettings.ollama = {
          ...(existing?.ollama || {}),
          baseUrl: ollamaUrl,
          model: modelKey,
        };
      }

      await window.electronAPI?.saveLLMSettings?.(nextSettings as never);
      setReadyLabel(`${activeProviderMeta.name} (${modelKey})`);
      setStep("start");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save AI settings.");
    } finally {
      setSaving(false);
    }
  };

  const finishOnboarding = (prompt?: string) => {
    void onComplete(true, prompt?.trim() || undefined);
  };

  return (
    <div className="start-screen-backdrop" role="dialog" aria-modal="true" aria-label="Welcome to CoWork">
      <div className="start-screen-card">
        <div className="start-screen-header">
          <div className="start-screen-badge">
            <Sparkles size={14} aria-hidden />
            CoWork
          </div>
          <h1 className="start-screen-title">
            {step === "brain" ? "Connect your AI brain" : "What should we work on first?"}
          </h1>
          <p className="start-screen-subtitle">
            {step === "brain"
              ? "Pick one AI provider or use local Ollama. You can connect apps, email, or Blender anytime later."
              : "Pick a starter idea or type anything below. CoWork only asks for permissions when a task needs them."}
          </p>
        </div>

        {step === "brain" ? (
          <>
            {!checking && readyLabel && (
              <div className="start-screen-ready-banner">
                <div className="start-screen-ready-text">
                  <strong>{readyLabel}</strong>
                  <span>Ready to use immediately with zero setup.</span>
                </div>
                <button
                  type="button"
                  className="start-screen-btn-primary"
                  onClick={() => void handleConnectBrain()}
                  disabled={saving}
                >
                  Use it
                  <ArrowRight size={15} />
                </button>
              </div>
            )}

            <div className="start-screen-providers" role="radiogroup" aria-label="AI provider">
              {allProviders.map((provider) => {
                const selected = provider.id === selectedProvider;
                return (
                  <button
                    key={provider.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`start-screen-provider-btn${selected ? " selected" : ""}`}
                    onClick={() => {
                      setSelectedProvider(provider.id);
                      setError(null);
                    }}
                  >
                    <span className="start-screen-provider-name">{provider.name}</span>
                    <span className="start-screen-provider-hint">{provider.hint}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="start-screen-more-toggle"
              onClick={() => setShowMoreProviders((open) => !open)}
            >
              {showMoreProviders ? (
                <>
                  Fewer providers <ChevronUp size={14} />
                </>
              ) : (
                <>
                  More providers <ChevronDown size={14} />
                </>
              )}
            </button>

            {activeProviderMeta.requiresKey && (
              <div className="start-screen-key-box">
                <label className="start-screen-label" htmlFor="start-screen-api-key">
                  <span>{activeProviderMeta.name} API key</span>
                  {activeProviderMeta.keyUrl && (
                    <a
                      className="start-screen-link"
                      href={activeProviderMeta.keyUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Get a key
                    </a>
                  )}
                </label>
                <input
                  id="start-screen-api-key"
                  type="password"
                  className="start-screen-input"
                  placeholder="Paste API key..."
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !saving) void handleConnectBrain();
                  }}
                />
              </div>
            )}

            {error && <div className="start-screen-error">{error}</div>}

            <div className="start-screen-actions">
              <button
                type="button"
                className="start-screen-btn-ghost"
                onClick={() => finishOnboarding()}
              >
                Skip for now
              </button>
              <button
                type="button"
                className="start-screen-btn-primary"
                onClick={() => void handleConnectBrain()}
                disabled={saving || (activeProviderMeta.requiresKey && !apiKey.trim())}
              >
                {saving ? "Connecting..." : "Continue"}
                <ArrowRight size={15} />
              </button>
            </div>
          </>
        ) : (
          <>
            {readyLabel && (
              <div className="start-screen-ready-banner">
                <div className="start-screen-ready-text">
                  <strong style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <CheckCircle2 size={15} /> {readyLabel}
                  </strong>
                  <span>Connected and ready.</span>
                </div>
                <button
                  type="button"
                  className="start-screen-btn-ghost"
                  onClick={() => setStep("brain")}
                >
                  Change
                </button>
              </div>
            )}

            <div className="start-screen-ideas">
              {STARTER_IDEAS.map((idea) => (
                <button
                  key={idea.title}
                  type="button"
                  className="start-screen-idea-card"
                  onClick={() => finishOnboarding(idea.prompt)}
                >
                  <span className="start-screen-idea-title">{idea.title}</span>
                  <span className="start-screen-idea-desc">{idea.description}</span>
                </button>
              ))}
            </div>

            <div className="start-screen-key-box">
              <input
                type="text"
                className="start-screen-input"
                placeholder="Or type anything you want help with..."
                value={customPrompt}
                onChange={(event) => setCustomPrompt(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") finishOnboarding(customPrompt);
                }}
              />
            </div>

            <div className="start-screen-actions">
              <button
                type="button"
                className="start-screen-btn-ghost"
                onClick={() => finishOnboarding()}
              >
                Open empty chat
              </button>
              <button
                type="button"
                className="start-screen-btn-primary"
                onClick={() => finishOnboarding(customPrompt)}
              >
                Start Working
                <ArrowRight size={15} />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

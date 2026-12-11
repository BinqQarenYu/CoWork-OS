import React from "react";
import type { GranularRoutingConfig } from "../../shared/types";

interface GranularRoutingSettingsSectionProps {
  value: GranularRoutingConfig;
  onChange: (next: GranularRoutingConfig) => void;
}

export const DEFAULT_GRANULAR_UI_CONFIG: Required<GranularRoutingConfig> = {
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
  ollamaLocalModel: "qwen2.5-coder:7b",
  ollamaLocalNumCtxCap: 16384,
};

function clampNumber(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

export const GranularRoutingSettingsSection: React.FC<GranularRoutingSettingsSectionProps> = ({
  value,
  onChange,
}) => {
  const cfg: Required<GranularRoutingConfig> = {
    ...DEFAULT_GRANULAR_UI_CONFIG,
    ...value,
  };

  const update = (patch: Partial<GranularRoutingConfig>) => {
    onChange({
      ...cfg,
      ...patch,
    });
  };

  return (
    <div className="settings-section">
      <h3>Granular Task Offloading &amp; 4-Tier Failover</h3>
      <p className="settings-description">
        Automatically classify requests by token size and route micro-tasks to Ollama Cloud (Route
        A), standard/heavy tasks to Gemini Free Tier (Route B) with 429/503 cooldown failover
        through DeepSeek (Route C) and Local Ollama (Route D).
      </p>

      <div className="settings-subsection" style={{ marginBottom: "12px" }}>
        <label className="settings-checkbox-label">
          <input
            type="checkbox"
            checked={cfg.enabled}
            onChange={(e) => update({ enabled: e.target.checked })}
          />
          <span>Enable Granular 4-Tier Provider Routing</span>
        </label>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
          gap: "12px",
          marginBottom: "12px",
        }}
      >
        <div>
          <label className="settings-label">Granular Offload Threshold (tokens)</label>
          <input
            className="settings-input"
            type="number"
            min={200}
            max={32000}
            step={100}
            value={cfg.granularOffloadTokenThreshold}
            onChange={(e) =>
              update({
                granularOffloadTokenThreshold: clampNumber(e.target.value, 2000, 200, 32000),
              })
            }
          />
          <p className="settings-hint">Calls below this estimate route to Ollama Cloud (Route A).</p>
        </div>

        <div>
          <label className="settings-label">Route A: Ollama Cloud (:cloud tag)</label>
          <input
            className="settings-input"
            type="text"
            value={cfg.ollamaCloudModel}
            placeholder="gemma4:cloud"
            onChange={(e) => update({ ollamaCloudModel: e.target.value })}
          />
          <p className="settings-hint">e.g. gemma4:cloud or gpt-oss:20b:cloud</p>
        </div>

        <div>
          <label className="settings-label">Route B: Gemini Cooldown (seconds)</label>
          <input
            className="settings-input"
            type="number"
            min={0}
            max={3600}
            step={5}
            value={cfg.geminiCooldownSeconds}
            onChange={(e) =>
              update({
                geminiCooldownSeconds: clampNumber(e.target.value, 60, 0, 3600),
              })
            }
          />
          <p className="settings-hint">Cooldown window after Gemini 429/503 before restoring.</p>
        </div>

        <div>
          <label className="settings-label">Route B: Gemini Pacing Delay (ms)</label>
          <input
            className="settings-input"
            type="number"
            min={0}
            max={60000}
            step={100}
            value={cfg.geminiMinIntervalMs}
            onChange={(e) =>
              update({
                geminiMinIntervalMs: clampNumber(e.target.value, 1200, 0, 60000),
              })
            }
          />
          <p className="settings-hint">Minimum gap between Gemini calls to avoid burst 429s.</p>
        </div>

        <div>
          <label className="settings-label">Route B: Gemini Standard Model</label>
          <input
            className="settings-input"
            type="text"
            value={cfg.geminiStandardModel}
            placeholder="gemini-2.5-flash"
            onChange={(e) => update({ geminiStandardModel: e.target.value })}
          />
        </div>

        <div>
          <label className="settings-label">Route B: Gemini Heavy Reasoning Model</label>
          <input
            className="settings-input"
            type="text"
            value={cfg.geminiHeavyModel}
            placeholder="gemini-2.5-pro"
            onChange={(e) => update({ geminiHeavyModel: e.target.value })}
          />
        </div>

        <div>
          <label className="settings-label">Route D: Local Ollama Safety-Net Model</label>
          <input
            className="settings-input"
            type="text"
            value={cfg.ollamaLocalModel}
            placeholder="qwen2.5-coder:7b"
            onChange={(e) => update({ ollamaLocalModel: e.target.value })}
          />
        </div>

        <div>
          <label className="settings-label">Route D: Local Ollama num_ctx Cap</label>
          <input
            className="settings-input"
            type="number"
            min={2048}
            max={131072}
            step={1024}
            value={cfg.ollamaLocalNumCtxCap}
            onChange={(e) =>
              update({
                ollamaLocalNumCtxCap: clampNumber(e.target.value, 16384, 2048, 131072),
              })
            }
          />
          <p className="settings-hint">Default 16384 keeps local inference safe on 4 GB VRAM.</p>
        </div>
      </div>

      <div className="settings-subsection" style={{ marginTop: "8px" }}>
        <label className="settings-checkbox-label">
          <input
            type="checkbox"
            checked={cfg.deepseekEscalationEnabled}
            onChange={(e) => update({ deepseekEscalationEnabled: e.target.checked })}
          />
          <span>Route C: Enable DeepSeek Paid Escalation Slot</span>
        </label>
        <p className="settings-hint">
          When OFF, Route C is skipped cleanly directly to Local Ollama (Route D). When ON, catches
          Gemini 429/503 or heavy reasoning using {cfg.deepseekRoutineModel} /{" "}
          {cfg.deepseekHeavyModel}.
        </p>
      </div>

      {cfg.deepseekEscalationEnabled && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: "12px",
            marginTop: "8px",
          }}
        >
          <div>
            <label className="settings-label">Route C: DeepSeek Routine Model</label>
            <input
              className="settings-input"
              type="text"
              value={cfg.deepseekRoutineModel}
              placeholder="deepseek-flash"
              onChange={(e) => update({ deepseekRoutineModel: e.target.value })}
            />
          </div>
          <div>
            <label className="settings-label">Route C: DeepSeek Heavy Model</label>
            <input
              className="settings-input"
              type="text"
              value={cfg.deepseekHeavyModel}
              placeholder="deepseek-v4-pro"
              onChange={(e) => update({ deepseekHeavyModel: e.target.value })}
            />
          </div>
        </div>
      )}
    </div>
  );
};

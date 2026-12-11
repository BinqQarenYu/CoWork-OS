import * as fs from "node:fs/promises";
import * as os from "node:os";
import { createLogger } from "./logger";

const logger = createLogger("ResourceGovernor");

export type HostStressLevel = "normal" | "elevated" | "critical";

export interface HostResourceThresholds {
  cpuWarnPercent: number;
  cpuCritPercent: number;
  ramWarnPercent: number;
  ramCritPercent: number;
  diskWarnPercent: number;
  diskCritPercent: number;
}

export const DEFAULT_RESOURCE_THRESHOLDS: HostResourceThresholds = {
  cpuWarnPercent: 75,
  cpuCritPercent: 90,
  ramWarnPercent: 78,
  ramCritPercent: 88,
  diskWarnPercent: 85,
  diskCritPercent: 93,
};

export interface HostResourceSnapshot {
  timestamp: number;
  cpuPercent: number;
  cpuCores: number;
  ramPercent: number;
  ramUsedMb: number;
  ramTotalMb: number;
  ramFreeMb: number;
  processRssMb: number;
  diskPercent: number | null;
  diskFreeGb: number | null;
  diskTotalGb: number | null;
  stressLevel: HostStressLevel;
}

interface CpuTotals {
  idle: number;
  total: number;
}

let lastCpuTotals: CpuTotals | null = null;
let lastCpuPercent = 0;

function readCpuTotals(): CpuTotals {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/** Non-blocking CPU utilization % computed from OS CPU tick deltas since last call. */
export function sampleCpuPercent(): number {
  const current = readCpuTotals();
  if (!lastCpuTotals) {
    lastCpuTotals = current;
    return lastCpuPercent;
  }
  const deltaTotal = current.total - lastCpuTotals.total;
  const deltaIdle = current.idle - lastCpuTotals.idle;
  lastCpuTotals = current;
  if (deltaTotal <= 0) {
    return lastCpuPercent;
  }
  const busy = Math.max(0, deltaTotal - deltaIdle);
  lastCpuPercent = Math.round((busy / deltaTotal) * 1000) / 10;
  return lastCpuPercent;
}

export function classifyHostStress(
  metrics: { cpuPercent: number; ramPercent: number; diskPercent: number | null },
  thresholds: HostResourceThresholds = DEFAULT_RESOURCE_THRESHOLDS,
): HostStressLevel {
  const disk = metrics.diskPercent ?? 0;
  if (
    metrics.ramPercent >= thresholds.ramCritPercent ||
    metrics.cpuPercent >= thresholds.cpuCritPercent ||
    disk >= thresholds.diskCritPercent
  ) {
    return "critical";
  }
  if (
    metrics.ramPercent >= thresholds.ramWarnPercent ||
    metrics.cpuPercent >= thresholds.cpuWarnPercent ||
    disk >= thresholds.diskWarnPercent
  ) {
    return "elevated";
  }
  return "normal";
}

/** Fast synchronous RAM + CPU snapshot for hot-path admission checks (no disk I/O). */
export function getQuickHostResourceState(
  thresholds: HostResourceThresholds = DEFAULT_RESOURCE_THRESHOLDS,
): Omit<HostResourceSnapshot, "diskPercent" | "diskFreeGb" | "diskTotalGb"> {
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const ramPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
  const cpuPercent = sampleCpuPercent();
  const processRssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

  return {
    timestamp: Date.now(),
    cpuPercent,
    cpuCores: os.cpus().length || 1,
    ramPercent,
    ramUsedMb: Math.round(usedBytes / (1024 * 1024)),
    ramTotalMb: Math.round(totalBytes / (1024 * 1024)),
    ramFreeMb: Math.round(freeBytes / (1024 * 1024)),
    processRssMb,
    stressLevel: classifyHostStress({ cpuPercent, ramPercent, diskPercent: null }, thresholds),
  };
}

/** Full async snapshot including SSD/disk headroom via fs.statfs(). */
export async function sampleHostResourcePressure(
  diskTargetPath: string = process.cwd(),
  thresholds: HostResourceThresholds = DEFAULT_RESOURCE_THRESHOLDS,
): Promise<HostResourceSnapshot> {
  const quick = getQuickHostResourceState(thresholds);
  let diskPercent: number | null = null;
  let diskFreeGb: number | null = null;
  let diskTotalGb: number | null = null;

  try {
    if (typeof fs.statfs === "function") {
      const stats = await fs.statfs(diskTargetPath);
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);
      const freeBytes = Number(stats.bavail) * Number(stats.bsize);
      if (totalBytes > 0) {
        const usedBytes = Math.max(0, totalBytes - freeBytes);
        diskPercent = Math.round((usedBytes / totalBytes) * 1000) / 10;
        diskFreeGb = Math.round((freeBytes / 1024 ** 3) * 100) / 100;
        diskTotalGb = Math.round((totalBytes / 1024 ** 3) * 100) / 100;
      }
    }
  } catch {
    // Best-effort; ignore unsupported filesystems
  }

  return {
    ...quick,
    diskPercent,
    diskFreeGb,
    diskTotalGb,
    stressLevel: classifyHostStress(
      { cpuPercent: quick.cpuPercent, ramPercent: quick.ramPercent, diskPercent },
      thresholds,
    ),
  };
}

export function shouldDeferBackgroundWork(
  snapshot: Pick<HostResourceSnapshot, "stressLevel">,
): boolean {
  return snapshot.stressLevel !== "normal";
}

/**
 * Dynamically step down local Ollama num_ctx when host RAM is saturated so local
 * quantized models never push a 24 GB RAM / 4 GB VRAM system into swap stalls or OOM.
 */
export function resolveSafeLocalOllamaNumCtx(
  configuredCap: number,
  ramPercent: number,
): number {
  const normalized = Math.max(2048, Math.floor(configuredCap));
  if (ramPercent >= 94) {
    return Math.min(normalized, 4096);
  }
  if (ramPercent >= DEFAULT_RESOURCE_THRESHOLDS.ramCritPercent) {
    return Math.min(normalized, 8192);
  }
  return normalized;
}

/**
 * Lower process priority to Below Normal so Windows UI and foreground apps stay
 * responsive even when CoWork OS runs heavy builds, embeddings, or background tasks.
 */
export function applyBelowNormalProcessPriority(pid: number = process.pid): boolean {
  try {
    const priority = os.constants?.priority?.PRIORITY_BELOW_NORMAL ?? 10;
    os.setPriority(pid, priority);
    return true;
  } catch (error) {
    logger.debug("Failed to set BELOW_NORMAL process priority:", error);
    return false;
  }
}

export function resetHostResourceSamplerForTests(): void {
  lastCpuTotals = null;
  lastCpuPercent = 0;
}

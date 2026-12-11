import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyHostStress,
  getQuickHostResourceState,
  resetHostResourceSamplerForTests,
  resolveSafeLocalOllamaNumCtx,
  sampleHostResourcePressure,
  shouldDeferBackgroundWork,
} from "../host-resource-monitor";
import { runStorageHygieneSweep } from "../../storage/storage-hygiene";

describe("Host Resource Monitor & Storage Hygiene", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    resetHostResourceSamplerForTests();
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("classifies normal, elevated, and critical stress levels accurately", () => {
    expect(classifyHostStress({ cpuPercent: 25, ramPercent: 55, diskPercent: 60 })).toBe("normal");
    expect(classifyHostStress({ cpuPercent: 76, ramPercent: 55, diskPercent: 60 })).toBe(
      "elevated",
    );
    expect(classifyHostStress({ cpuPercent: 20, ramPercent: 79, diskPercent: 60 })).toBe(
      "elevated",
    );
    expect(classifyHostStress({ cpuPercent: 20, ramPercent: 89, diskPercent: 60 })).toBe(
      "critical",
    );
    expect(classifyHostStress({ cpuPercent: 92, ramPercent: 50, diskPercent: 60 })).toBe(
      "critical",
    );
    expect(classifyHostStress({ cpuPercent: 20, ramPercent: 50, diskPercent: 94 })).toBe(
      "critical",
    );
  });

  it("defers background work when stressLevel is elevated or critical", () => {
    expect(shouldDeferBackgroundWork({ stressLevel: "normal" })).toBe(false);
    expect(shouldDeferBackgroundWork({ stressLevel: "elevated" })).toBe(true);
    expect(shouldDeferBackgroundWork({ stressLevel: "critical" })).toBe(true);
  });

  it("steps local Ollama num_ctx cap down when host RAM is critically saturated", () => {
    expect(resolveSafeLocalOllamaNumCtx(16384, 65)).toBe(16384);
    expect(resolveSafeLocalOllamaNumCtx(16384, 88)).toBe(8192);
    expect(resolveSafeLocalOllamaNumCtx(16384, 95)).toBe(4096);
    expect(resolveSafeLocalOllamaNumCtx(4096, 89)).toBe(4096);
  });

  it("samples real host RAM, CPU, and disk metrics without blocking", async () => {
    const quick = getQuickHostResourceState();
    expect(quick.ramTotalMb).toBeGreaterThan(0);
    expect(quick.cpuCores).toBeGreaterThan(0);

    const full = await sampleHostResourcePressure(os.tmpdir());
    expect(full.ramPercent).toBeGreaterThanOrEqual(0);
    expect(full.ramPercent).toBeLessThanOrEqual(100);
    if (full.diskTotalGb !== null) {
      expect(full.diskTotalGb).toBeGreaterThan(0);
    }
  });

  it("rotates old backups, prunes stale Partitions, and truncates oversized logs", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cowork-hygiene-"));
    tempDirs.push(root);

    const backupsDir = path.join(root, "backups");
    const partitionsDir = path.join(root, "Partitions");
    const logsDir = path.join(root, "logs");
    await fs.mkdir(backupsDir, { recursive: true });
    await fs.mkdir(partitionsDir, { recursive: true });
    await fs.mkdir(logsDir, { recursive: true });

    // Create 4 backups, keep newest 2
    for (let i = 0; i < 4; i++) {
      const f = path.join(backupsDir, `backup-${i}.db`);
      await fs.writeFile(f, `data-${i}`.repeat(20));
      const ts = new Date(1_000_000 + i * 10_000);
      await fs.utimes(f, ts, ts);
    }

    // Create 1 stale partition (40d old) and 1 fresh partition
    const stalePart = path.join(partitionsDir, "ws-old");
    const freshPart = path.join(partitionsDir, "ws-new");
    await fs.mkdir(stalePart, { recursive: true });
    await fs.mkdir(freshPart, { recursive: true });
    await fs.writeFile(path.join(stalePart, "cache.bin"), "x".repeat(512));
    await fs.writeFile(path.join(freshPart, "cache.bin"), "y".repeat(512));

    const now = 5_000_000_000;
    const oldTime = new Date(now - 40 * 24 * 60 * 60 * 1000);
    const freshTime = new Date(now - 1 * 24 * 60 * 60 * 1000);
    await fs.utimes(stalePart, oldTime, oldTime);
    await fs.utimes(freshPart, freshTime, freshTime);

    // Create oversized log > maxLogBytes (100 bytes for test)
    const bigLog = path.join(logsDir, "standalone.log");
    await fs.writeFile(bigLog, "L".repeat(2500));

    const report = await runStorageHygieneSweep({
      userDataDir: root,
      logDir: logsDir,
      keepBackups: 2,
      maxLogBytes: 1000,
      now,
    });

    expect(report.backupsRotated).toBe(2);
    expect(report.partitionsPruned).toBe(1);
    expect(report.logsTrimmed).toBe(1);
    expect(report.bytesReclaimed).toBeGreaterThan(0);

    const remainingBackups = (await fs.readdir(backupsDir)).sort();
    expect(remainingBackups).toEqual(["backup-2.db", "backup-3.db"]);
    const remainingPartitions = await fs.readdir(partitionsDir);
    expect(remainingPartitions).toEqual(["ws-new"]);
  });
});

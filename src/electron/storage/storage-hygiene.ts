import * as fs from "node:fs/promises";
import * as path from "node:path";
import { BACKUPS_FOLDER } from "./storage-breakdown";
import { createLogger } from "../utils/logger";

const logger = createLogger("StorageHygiene");

const DEFAULT_KEEP_BACKUPS = 15;
const DEFAULT_MAX_LOG_BYTES = 20 * 1024 * 1024;
const LOG_TRUNCATE_TAIL_BYTES = 2 * 1024 * 1024;
const DEFAULT_STALE_PARTITION_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const PARTITIONS_FOLDER = "Partitions";

export interface StorageHygieneReport {
  backupsRotated: number;
  logsTrimmed: number;
  partitionsPruned: number;
  bytesReclaimed: number;
  durationMs: number;
}

async function dirSizeBytes(dirPath: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        total += await dirSizeBytes(fullPath);
      } else if (entry.isFile()) {
        const stat = await fs.lstat(fullPath);
        total += stat.size;
      }
    }
  } catch {
    // Ignore unreadable dirs
  }
  return total;
}

async function rotateBackups(backupsDir: string, keep: number): Promise<{ rotated: number; bytes: number }> {
  let rotated = 0;
  let bytes = 0;
  try {
    const entries = await fs.readdir(backupsDir, { withFileTypes: true });
    const files: Array<{ fullPath: string; mtimeMs: number; size: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() && !entry.isDirectory()) continue;
      const fullPath = path.join(backupsDir, entry.name);
      const stat = await fs.lstat(fullPath);
      const size = entry.isDirectory() ? await dirSizeBytes(fullPath) : stat.size;
      files.push({ fullPath, mtimeMs: stat.mtimeMs, size });
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const old of files.slice(keep)) {
      await fs.rm(old.fullPath, { recursive: true, force: true });
      rotated += 1;
      bytes += old.size;
    }
  } catch {
    // backupsDir missing or unreadable
  }
  return { rotated, bytes };
}

async function trimOversizedLogs(logDir: string, maxBytes: number): Promise<{ trimmed: number; bytes: number }> {
  let trimmed = 0;
  let bytes = 0;
  try {
    const entries = await fs.readdir(logDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
      const fullPath = path.join(logDir, entry.name);
      const stat = await fs.lstat(fullPath);
      if (stat.size <= maxBytes) continue;
      const handle = await fs.open(fullPath, "r+");
      try {
        const tailLen = Math.min(LOG_TRUNCATE_TAIL_BYTES, stat.size);
        const buf = Buffer.allocUnsafe(tailLen);
        await handle.read(buf, 0, tailLen, stat.size - tailLen);
        await handle.truncate(0);
        await handle.write(buf, 0, tailLen, 0);
        trimmed += 1;
        bytes += stat.size - tailLen;
      } finally {
        await handle.close();
      }
    }
  } catch {
    // logDir missing or locked by active process
  }
  return { trimmed, bytes };
}

async function pruneStalePartitions(
  partitionsDir: string,
  maxAgeMs: number,
  now: number,
): Promise<{ pruned: number; bytes: number }> {
  let pruned = 0;
  let bytes = 0;
  try {
    const entries = await fs.readdir(partitionsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const fullPath = path.join(partitionsDir, entry.name);
      const stat = await fs.lstat(fullPath);
      if (now - stat.mtimeMs < maxAgeMs) continue;
      const size = await dirSizeBytes(fullPath);
      await fs.rm(fullPath, { recursive: true, force: true });
      pruned += 1;
      bytes += size;
    }
  } catch {
    // Partitions dir missing or locked
  }
  return { pruned, bytes };
}

export async function runStorageHygieneSweep(options: {
  userDataDir: string;
  logDir?: string;
  keepBackups?: number;
  maxLogBytes?: number;
  stalePartitionAgeMs?: number;
  now?: number;
}): Promise<StorageHygieneReport> {
  const startedAt = Date.now();
  const now = options.now ?? startedAt;
  const backupsDir = path.join(options.userDataDir, BACKUPS_FOLDER);
  const partitionsDir = path.join(options.userDataDir, PARTITIONS_FOLDER);
  const logDir =
    options.logDir ||
    (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "CoWorkOS", "logs") : "");

  const [backupRes, partitionRes, logRes] = await Promise.all([
    rotateBackups(backupsDir, options.keepBackups ?? DEFAULT_KEEP_BACKUPS),
    pruneStalePartitions(
      partitionsDir,
      options.stalePartitionAgeMs ?? DEFAULT_STALE_PARTITION_AGE_MS,
      now,
    ),
    logDir ? trimOversizedLogs(logDir, options.maxLogBytes ?? DEFAULT_MAX_LOG_BYTES) : { trimmed: 0, bytes: 0 },
  ]);

  const report: StorageHygieneReport = {
    backupsRotated: backupRes.rotated,
    logsTrimmed: logRes.trimmed,
    partitionsPruned: partitionRes.pruned,
    bytesReclaimed: backupRes.bytes + partitionRes.bytes + logRes.bytes,
    durationMs: Date.now() - startedAt,
  };

  if (report.bytesReclaimed > 0) {
    logger.info("Storage hygiene sweep reclaimed disk space", report);
  }
  return report;
}

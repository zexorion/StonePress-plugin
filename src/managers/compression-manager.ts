import * as fs from "fs/promises";
import * as path from "path";
import { App, FileSystemAdapter, TFile, normalizePath } from "obsidian";
import { buildCompressionPreset } from "../constants";
import {
  compressImageWithCanvas,
  isAnimatedWebp,
  isApng,
} from "../engines/canvas-engine";
import { compressWithFfmpeg } from "../engines/ffmpeg-engine";
import {
  BatchProgress,
  BatchSummary,
  CompressionResult,
  MediaItem,
  StonePressSettings,
} from "../types";
import {
  BackupManager,
  atomicReplaceDiskFile,
  atomicWriteBufferToDisk,
} from "./backup-manager";
import { HistoryManager } from "./history-manager";
import { renameFileAndSyncOpenEditors } from "./link-sync";

interface NodeFsCopyOnly {
  copyFile(src: string, dest: string): Promise<void>;
}

interface NodePathOnly {
  dirname(p: string): string;
  join(...paths: string[]): string;
}

const nodeFsCopy = fs as unknown as NodeFsCopyOnly;
const nodePathOnly = path as unknown as NodePathOnly;

function normalizeSkipReasonLabel(reason?: string): string {
  switch (reason) {
    case "Compressed file is not smaller":
      return "not smaller";
    case "Animated image skipped to preserve animation":
      return "animated";
    case "Already compressed":
      return "already compressed";
    case "WAV conversion disabled":
      return "WAV disabled";
    case "Cancelled":
      return "cancelled";
    default:
      return reason && reason.trim().length > 0 ? reason.trim() : "other";
  }
}

export interface CompressionQueueHandle {
  enqueue(items: MediaItem[]): number;
  hasPath(filePath: string): boolean;
  cancel(): void;
  getProgress(): BatchProgress;
  isCancelling(): boolean;
  promise: Promise<BatchSummary>;
}

export class CompressionManager {
  private readonly backupManager: BackupManager;
  private readonly historyManager: HistoryManager;

  constructor(
    private readonly app: App,
    private readonly settings: StonePressSettings,
    historyManager?: HistoryManager,
    private readonly onInternalPathWrite?: (filePath: string) => void
  ) {
    this.backupManager = new BackupManager(app, settings);
    this.historyManager = historyManager ?? new HistoryManager(app, settings);
  }

  private getDiskPath(file: TFile): string {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) {
      throw new Error("Local filesystem access is required for FFmpeg.");
    }
    return adapter.getFullPath(file.path);
  }

  private buildUniqueRenamedPath(file: TFile, newExt: string): string {
    const dir = file.parent?.path && file.parent.path !== "/" ? file.parent.path : "";
    const base = file.basename;
    let candidate = normalizePath(dir ? `${dir}/${base}.${newExt}` : `${base}.${newExt}`);
    let counter = 1;

    while (this.app.vault.getAbstractFileByPath(candidate)) {
      candidate = normalizePath(
        dir ? `${dir}/${base}-${counter}.${newExt}` : `${base}-${counter}.${newExt}`
      );
      counter++;
    }
    return candidate;
  }

  async compressItem(
    item: MediaItem,
    signal?: AbortSignal
  ): Promise<CompressionResult> {
    const { file, type } = item;
    const previousPath = normalizePath(file.path);
    const freshStat = await this.app.vault.adapter.stat(previousPath);
    const originalSize = freshStat?.size ?? file.stat.size;

    if (signal?.aborted) {
      return {
        file,
        status: "skipped",
        originalBytes: originalSize,
        newBytes: originalSize,
        reason: "Cancelled",
      };
    }

    if (type === "audio" && file.extension.toLowerCase() === "wav" && !this.settings.convertWavToMp3) {
      return {
        file,
        status: "skipped",
        originalBytes: originalSize,
        newBytes: originalSize,
        reason: "WAV conversion disabled",
      };
    }

    if (!item.forceRecompress) {
      const lookup = await this.historyManager.lookup(file, this.backupManager);
      if (lookup.alreadyCompressed) {
        return {
          file,
          status: "skipped",
          originalBytes: originalSize,
          newBytes: originalSize,
          reason: "Already compressed",
        };
      }
    }

    try {
      // Unified animated WebP / APNG guard across both Canvas and FFmpeg engines
      let preloadedImageBytes: ArrayBuffer | null = null;
      if (type === "image") {
        const extLower = file.extension.toLowerCase();
        if (extLower === "webp" || extLower === "png") {
          preloadedImageBytes = await this.app.vault.readBinary(file);
          if (
            (extLower === "webp" && isAnimatedWebp(preloadedImageBytes)) ||
            (extLower === "png" && isApng(preloadedImageBytes))
          ) {
            return {
              file,
              status: "skipped",
              originalBytes: preloadedImageBytes.byteLength,
              newBytes: preloadedImageBytes.byteLength,
              reason: "Animated image skipped to preserve animation",
            };
          }
        }
      }

      const useCanvas = type === "image" && this.settings.imageEngine === "canvas";

      if (useCanvas) {
        const originalBytes =
          preloadedImageBytes ?? (await this.app.vault.readBinary(file));

        const output = await compressImageWithCanvas(
          originalBytes,
          file.extension,
          this.settings
        );

        if (this.settings.skipIfLarger && output.data.byteLength >= originalBytes.byteLength) {
          return {
            file,
            status: "skipped",
            originalBytes: originalBytes.byteLength,
            newBytes: originalBytes.byteLength,
            reason: "Compressed file is not smaller",
          };
        }

        const backupFolderLabel = await this.backupManager.backupOriginal(
          file,
          originalBytes
        );

        this.onInternalPathWrite?.(previousPath);
        const adapter = this.app.vault.adapter;
        if (adapter instanceof FileSystemAdapter) {
          await atomicWriteBufferToDisk(
            output.data,
            adapter.getFullPath(previousPath)
          );
        } else {
          await this.app.vault.modifyBinary(file, output.data);
        }

        let newPath: string | undefined;
        if (output.targetExtension.toLowerCase() !== file.extension.toLowerCase()) {
          newPath = this.buildUniqueRenamedPath(file, output.targetExtension);
          this.onInternalPathWrite?.(newPath);
          try {
            await renameFileAndSyncOpenEditors(
              this.app,
              file,
              previousPath,
              newPath
            );
          } catch (renameErr) {
            if (adapter instanceof FileSystemAdapter) {
              await atomicWriteBufferToDisk(
                originalBytes,
                adapter.getFullPath(previousPath)
              ).catch(() => undefined);
            } else {
              await this.app.vault
                .modifyBinary(file, originalBytes)
                .catch(() => undefined);
            }
            throw renameErr;
          }
        }

        const preset = buildCompressionPreset(
          type,
          output.targetExtension,
          this.settings
        );
        try {
          await this.historyManager.record(
            file,
            originalBytes.byteLength,
            preset,
            previousPath
          );
        } catch (histErr) {
          console.warn(
            "StonePress: failed to record compression history",
            histErr
          );
        }

        return {
          file,
          status: "compressed",
          originalBytes: originalBytes.byteLength,
          newBytes: output.data.byteLength,
          backupFolderLabel,
          newPath,
        };
      }

      const inputDiskPath = this.getDiskPath(file);
      const output = await compressWithFfmpeg(
        inputDiskPath,
        file.extension,
        type,
        this.settings,
        signal
      );

      try {
        if (this.settings.skipIfLarger && output.sizeBytes >= originalSize) {
          return {
            file,
            status: "skipped",
            originalBytes: originalSize,
            newBytes: originalSize,
            reason: "Compressed file is not smaller",
          };
        }

        const backupFolderLabel = await this.backupManager.backupOriginalFromDisk(
          file,
          inputDiskPath
        );

        const needsRename =
          output.targetExtension.toLowerCase() !== file.extension.toLowerCase();
        let rollbackDiskPath: string | null = null;
        if (needsRename && !this.settings.enableBackup) {
          rollbackDiskPath = nodePathOnly.join(
            nodePathOnly.dirname(output.outputPath),
            "rollback-original"
          );
          await nodeFsCopy.copyFile(inputDiskPath, rollbackDiskPath);
        }

        this.onInternalPathWrite?.(previousPath);
        await atomicReplaceDiskFile(output.outputPath, inputDiskPath);

        let newPath: string | undefined;
        if (needsRename) {
          newPath = this.buildUniqueRenamedPath(file, output.targetExtension);
          this.onInternalPathWrite?.(newPath);
          try {
            await renameFileAndSyncOpenEditors(
              this.app,
              file,
              previousPath,
              newPath
            );
          } catch (renameErr) {
            if (rollbackDiskPath) {
              await atomicReplaceDiskFile(rollbackDiskPath, inputDiskPath).catch(
                () => undefined
              );
            } else {
              const backupMatch = await this.backupManager.findBackupForFile(file);
              if (
                backupMatch &&
                this.app.vault.adapter instanceof FileSystemAdapter
              ) {
                const backupDiskPath = this.app.vault.adapter.getFullPath(
                  backupMatch.backupPath
                );
                await atomicReplaceDiskFile(backupDiskPath, inputDiskPath).catch(
                  () => undefined
                );
              }
            }
            throw renameErr;
          }
        }

        const preset = buildCompressionPreset(
          type,
          output.targetExtension,
          this.settings
        );
        try {
          await this.historyManager.record(
            file,
            originalSize,
            preset,
            previousPath
          );
        } catch (histErr) {
          console.warn(
            "StonePress: failed to record compression history",
            histErr
          );
        }

        return {
          file,
          status: "compressed",
          originalBytes: originalSize,
          newBytes: output.sizeBytes,
          backupFolderLabel,
          newPath,
        };
      } finally {
        await output.cleanup();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "Cancelled" || signal?.aborted) {
        return {
          file,
          status: "skipped",
          originalBytes: originalSize,
          newBytes: originalSize,
          reason: "Cancelled",
        };
      }
      return {
        file,
        status: "failed",
        originalBytes: originalSize,
        newBytes: originalSize,
        reason: message,
      };
    }
  }

  startQueue(
    initialItems: MediaItem[],
    onProgress?: (progress: BatchProgress) => void,
    externalSignal?: AbortSignal
  ): CompressionQueueHandle {
    const controller = new AbortController();
    const onExternalAbort = (): void => {
      controller.abort();
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, {
          once: true,
        });
      }
    }

    const queue: MediaItem[] = [];
    const pendingPaths = new Set<string>();
    let activePath: string | null = null;
    let total = 0;
    let current = 0;
    let compressed = 0;
    let skipped = 0;
    let failed = 0;
    let totalOriginalBytes = 0;
    let totalNewBytes = 0;
    let finished = false;
    const backupFolders = new Set<string>();
    const errors: string[] = [];
    const skipReasons: Record<string, number> = {};
    let skippedPngNotSmaller = 0;

    for (const item of initialItems) {
      const normPath = normalizePath(item.file.path);
      if (pendingPaths.has(normPath)) continue;
      pendingPaths.add(normPath);
      queue.push(item);
      total++;
    }

    let latestProgress: BatchProgress = {
      current: 0,
      total,
      currentFile: queue[0]?.file.name ?? "",
      compressed: 0,
      skipped: 0,
      failed: 0,
    };

    const emitProgress = (): void => {
      onProgress?.({ ...latestProgress });
    };

    const enqueue = (newItems: MediaItem[]): number => {
      if (finished || controller.signal.aborted) {
        return 0;
      }
      let added = 0;
      for (const item of newItems) {
        const normPath = normalizePath(item.file.path);
        if (normPath === activePath || pendingPaths.has(normPath)) {
          continue;
        }
        pendingPaths.add(normPath);
        queue.push(item);
        total++;
        added++;
      }
      if (added > 0) {
        latestProgress = {
          ...latestProgress,
          total,
        };
        emitProgress();
      }
      return added;
    };

    const run = async (): Promise<BatchSummary> => {
      try {
        while (queue.length > 0) {
          if (controller.signal.aborted) {
            break;
          }

          const item = queue.shift();
          if (!item) break;

          const normPath = normalizePath(item.file.path);
          pendingPaths.delete(normPath);
          activePath = normPath;
          current++;

          latestProgress = {
            current,
            total,
            currentFile: item.file.name,
            compressed,
            skipped,
            failed,
          };
          emitProgress();

          const res = await this.compressItem(item, controller.signal);
          activePath = null;

          if (res.status === "compressed") {
            compressed++;
            totalOriginalBytes += res.originalBytes;
            totalNewBytes += res.newBytes;
            if (res.backupFolderLabel) {
              backupFolders.add(res.backupFolderLabel);
            }
          } else if (res.status === "skipped") {
            skipped++;
            const reasonLabel = normalizeSkipReasonLabel(res.reason);
            skipReasons[reasonLabel] = (skipReasons[reasonLabel] ?? 0) + 1;
            if (
              res.reason === "Compressed file is not smaller" &&
              item.file.extension.toLowerCase() === "png"
            ) {
              skippedPngNotSmaller++;
            }
          } else {
            failed++;
            errors.push(`${item.file.name}: ${res.reason ?? "Unknown error"}`);
          }

          latestProgress = {
            current,
            total,
            currentFile: item.file.name,
            compressed,
            skipped,
            failed,
          };
          emitProgress();
        }
      } finally {
        finished = true;
        activePath = null;
        pendingPaths.clear();
        externalSignal?.removeEventListener("abort", onExternalAbort);
        await this.historyManager.saveIfDirty();
      }

      return {
        compressed,
        skipped,
        failed,
        cancelled: controller.signal.aborted,
        totalOriginalBytes,
        totalNewBytes,
        backupFolders: Array.from(backupFolders),
        errors,
        skipReasons,
        skippedPngNotSmaller,
      };
    };

    const promise = run();

    return {
      enqueue,
      hasPath: (filePath: string) => {
        const norm = normalizePath(filePath);
        return norm === activePath || pendingPaths.has(norm);
      },
      cancel: () => controller.abort(),
      getProgress: () => ({ ...latestProgress }),
      isCancelling: () => controller.signal.aborted,
      promise,
    };
  }

  async compressBatch(
    items: MediaItem[],
    onProgress?: (progress: BatchProgress) => void,
    signal?: AbortSignal
  ): Promise<BatchSummary> {
    const handle = this.startQueue(items, onProgress, signal);
    return await handle.promise;
  }
}
